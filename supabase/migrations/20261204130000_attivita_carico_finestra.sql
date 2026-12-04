-- =====================================================================================================
-- Carico di lavoro: calcolo solo per le attività che possono toccare la finestra.
--
-- tasks_private.carico chiamava carico_giri per ogni attività aperta delle persone chieste, anche per quelle
-- lontane dalla finestra. Ora:
-- - le attività singole passano solo se la scadenza o i giorni da data_inizio alla scadenza cadono nella finestra;
-- - le ricorrenti passano solo se la data di fine non è prima della finestra;
-- - le scadute si contano come prima su tutte (non dipendono dalla finestra).
-- Stessi risultati di prima. Tolto anche l'having, sempre vero (ogni giro vale 1 in uno dei tre conteggi).
-- =====================================================================================================

set lock_timeout = '5s';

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
  -- Solo quelle che possono dare qualcosa nella finestra.
  vicine as (
    select * from base b
    where case
      -- Ricorrenti: ogni giro che conta è tra p_dal e la data di fine.
      when b.ricorrenza_unita is not null then b.ricorrenza_fine is null or b.ricorrenza_fine >= p_dal
      -- Singole: la scadenza non è prima della finestra e la scadenza (o l'inizio) non è dopo.
      else b.scadenza >= p_dal and least(coalesce(b.data_inizio, b.scadenza), b.scadenza) <= p_al
    end
  ),
  giri as (
    select b.persona, g.giorno as giorno,
           (not g.piu and b.ricorrenza_unita is distinct from 'day')::int as in_scadenza,
           g.piu::int as su_piu_giorni,
           (not g.piu and b.ricorrenza_unita is not distinct from 'day')::int as routine,
           case when not g.piu and b.ricorrenza_unita is distinct from 'day' then coalesce(b.stima_minuti, 0) else 0 end as minuti
    from vicine b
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
  union all
  -- Scadute: scadenza già passata (le giornaliere sono routine, non scadute).
  select persona, null::date, 0, 0, 0, 0, count(*)::int
  from base
  where scadenza < tasks_private.oggi() and ricorrenza_unita is distinct from 'day'
  group by persona
  order by 1, 2 nulls last
$$;

revoke all on function tasks_private.carico(uuid[], date, date, uuid) from public, anon, authenticated;
