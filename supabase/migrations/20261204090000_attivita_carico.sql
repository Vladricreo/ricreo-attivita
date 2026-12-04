-- =====================================================================================================
-- Carico di lavoro: quante attività ha ogni persona, giorno per giorno.
--
-- - tasks.carico(persone, dal, al, escludi): solo NUMERI per persona e giorno, mai id o titoli, quindi lo può
--   chiamare qualsiasi persona attiva anche per attività che la RLS non le farebbe vedere.
-- - Una riga per (persona, giorno) con almeno un numero diverso da zero: in_scadenza (non routine), su_piu_giorni
--   (attività con data d'inizio, nei giorni lavorativi dall'inizio al giorno prima della scadenza), routine
--   (giornaliere, qualsiasi intervallo), minuti (somma delle stime delle in_scadenza), scadute = 0.
-- - Più una riga per persona con giorno = null e solo scadute (scadenza già passata), se maggiore di zero.
-- - Non contano: senza scadenza, personali, in attesa, completate/archiviate/eliminate, quelle in cui la
--   persona ha già fatto la sua parte (conferma di tutti). Contano solo le persone attive.
-- - Le ricorrenti contano su ogni giro dalla scadenza attuale in avanti, fino alla data di fine.
-- - La finestra è al massimo di 62 giorni.
-- =====================================================================================================

set lock_timeout = '5s';

-- Giri di una ricorrente (o l'unica scadenza di un'attività singola) che toccano la finestra [p_dal, p_al].
-- piu = false: il giorno è una scadenza; piu = true: è un giorno lavorativo "in mezzo" (da data_inizio al
-- giorno prima della scadenza). Anche i giri dopo p_al contano se il loro periodo arriva dentro la finestra.
create or replace function tasks_private.carico_giri(
  p_scadenza date, p_inizio date, p_unita text, p_n integer, p_giorno smallint, p_fine date,
  p_lavorativi boolean, p_dal date, p_al date
)
returns table (giorno date, piu boolean)
language plpgsql
stable
set search_path = ''
as $$
declare
  v date := p_scadenza;
  v_durata integer := case when p_inizio is not null and p_inizio < p_scadenza then p_scadenza - p_inizio else 0 end;
  v_giri integer := 0;
  x date;
begin
  loop
    exit when v > p_al + v_durata or (p_fine is not null and v > p_fine) or v_giri > 5000;
    if v between p_dal and p_al then
      giorno := v; piu := false; return next;
    end if;
    if v_durata > 0 then
      for x in select d::date from generate_series(greatest(v - v_durata, p_dal), least(v - 1, p_al), interval '1 day') d loop
        if tasks_private.giorno_lavorativo(x) then
          giorno := x; piu := true; return next;
        end if;
      end loop;
    end if;
    exit when p_unita is null;
    v := tasks_private.prossima_data(v, p_unita, coalesce(p_n, 1), p_giorno);
    if p_lavorativi then
      v := tasks_private.primo_lavorativo(v);
    end if;
    v_giri := v_giri + 1;
  end loop;
end;
$$;

-- Calcolo del carico (security definer: legge anche le attività che chi chiama non vede, ma restituisce
-- solo conteggi).
create or replace function tasks_private.carico(p_persone uuid[], p_dal date, p_al date, p_escludi uuid)
returns table (user_id uuid, giorno date, in_scadenza integer, su_piu_giorni integer, routine integer, minuti integer, scadute integer)
language sql
stable
security definer
set search_path = ''
as $$
  with base as (
    select a.user_id as persona, t.scadenza, t.data_inizio, t.stima_minuti, t.ricorrenza_unita, t.ricorrenza_intervallo,
           t.ricorrenza_giorno, t.ricorrenza_fine, t.giorni_lavorativi
    from tasks.assegnatari a
    join tasks.task t on t.id = a.task_id
    join public."User" u on u."authUserId" = a.user_id and u."isActive"
    left join tasks.task p on p.id = t.padre_id
    where a.user_id = any (p_persone)
      and a.fatto_at is null
      and t.scadenza is not null
      and not t.personale
      and t.attesa_motivo is null
      and t.completata_at is null and t.archiviata_at is null and t.eliminata_at is null
      and t.id is distinct from p_escludi
      -- Una sottotask segue la sorte della principale: chiusa, nel cestino o in attesa non conta.
      and (p.id is null or (p.attesa_motivo is null and p.completata_at is null and p.archiviata_at is null and p.eliminata_at is null))
  ),
  giri as (
    select b.persona, g.giorno as giorno,
           (not g.piu and b.ricorrenza_unita is distinct from 'day')::int as in_scadenza,
           g.piu::int as su_piu_giorni,
           (not g.piu and b.ricorrenza_unita is not distinct from 'day')::int as routine,
           case when not g.piu and b.ricorrenza_unita is distinct from 'day' then coalesce(b.stima_minuti, 0) else 0 end as minuti
    from base b
    cross join lateral tasks_private.carico_giri(
      b.scadenza,
      case when b.ricorrenza_unita = 'day' then null else b.data_inizio end,
      b.ricorrenza_unita, b.ricorrenza_intervallo, b.ricorrenza_giorno, b.ricorrenza_fine, b.giorni_lavorativi,
      p_dal, p_al
    ) g
  )
  select persona, giorno, sum(in_scadenza)::int, sum(su_piu_giorni)::int, sum(routine)::int, sum(minuti)::int, 0
  from giri
  group by persona, giorno
  having sum(in_scadenza) + sum(su_piu_giorni) + sum(routine) + sum(minuti) > 0
  union all
  -- Scadute: scadenza già passata (le giornaliere sono routine, non scadute).
  select persona, null::date, 0, 0, 0, 0, count(*)::int
  from base
  where scadenza < tasks_private.oggi() and ricorrenza_unita is distinct from 'day'
  group by persona
  order by 1, 2 nulls last
$$;

-- Carico di lavoro di più persone in una finestra di giorni (vedi l'intestazione). p_escludi: un'attività da
-- non contare (quella che si sta pianificando).
create or replace function tasks.carico(p_persone uuid[], p_dal date, p_al date, p_escludi uuid default null)
returns table (user_id uuid, giorno date, in_scadenza integer, su_piu_giorni integer, routine integer, minuti integer, scadute integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not tasks_private.e_attivo() then
    raise exception 'Accesso non consentito.' using errcode = '42501';
  end if;
  if p_dal is null or p_al is null or p_al < p_dal or p_al - p_dal > 62 then
    raise exception 'Finestra di giorni non valida (al massimo 62 giorni).' using errcode = '22023';
  end if;
  -- p_escludi vale solo per un'attività che chi chiama vede: altrimenti confrontando i risultati si scoprirebbe
  -- qualcosa di quella che non vede (si ignora senza errore, che a sua volta svelerebbe che esiste).
  return query select * from tasks_private.carico(
    coalesce(p_persone, '{}'), p_dal, p_al,
    case when p_escludi is not null and tasks_private.puo_vedere(p_escludi) then p_escludi end);
end;
$$;

revoke all on function tasks_private.carico_giri(date, date, text, integer, smallint, date, boolean, date, date) from public, anon, authenticated;
revoke all on function tasks_private.carico(uuid[], date, date, uuid) from public, anon, authenticated;
grant execute on function tasks_private.carico_giri(date, date, text, integer, smallint, date, boolean, date, date) to service_role;
grant execute on function tasks_private.carico(uuid[], date, date, uuid) to service_role;
revoke all on function tasks.carico(uuid[], date, date, uuid) from public, anon;
grant execute on function tasks.carico(uuid[], date, date, uuid) to authenticated, service_role;
