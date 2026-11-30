-- =====================================================================================================
-- Checklist del turno.
-- - Ricorrenti con ora di comparsa: restano nascoste fino a quell'ora del giorno in cui ricompaiono
--   (lo decide l'interfaccia, come il preavviso).
-- - Voci della checklist con una risposta: fatta, N/A ("non serve oggi") o in sospeso (motivo e prossimo passo).
-- - Opzione "si chiude solo con la checklist completa": l'attività non si completa finché una voce è senza risposta.
-- - A ogni completamento le voci finiscono nello storico del giro (completamenti.voci); al nuovo giro si azzerano,
--   e annullare il completamento le rimette com'erano.
-- Trigger separati da task_prima/task_dopo: l'ordine alfabetico dei nomi decide quando scattano.
-- =====================================================================================================

alter table tasks.task add column if not exists ora_comparsa time;
alter table tasks.task add column if not exists checklist_obbligatoria boolean not null default false;
alter table tasks.task drop constraint if exists task_ora_comparsa_check;
alter table tasks.task add constraint task_ora_comparsa_check check (ora_comparsa is null or ricorrenza_unita is not null);
comment on column tasks.task.ora_comparsa is 'Ricorrenti: ora (Roma) da cui ricompaiono il giorno in cui tornano visibili. Null = da inizio giornata.';
comment on column tasks.task.checklist_obbligatoria is 'Se vero, l''attività si completa solo quando ogni voce della checklist è fatta, N/A o in sospeso.';

alter table tasks.checklist add column if not exists esito text;
alter table tasks.checklist add column if not exists motivo text;
alter table tasks.checklist add column if not exists prossimo_passo text;
alter table tasks.checklist add column if not exists esito_at timestamptz;
alter table tasks.checklist add column if not exists esito_da uuid;
alter table tasks.checklist drop constraint if exists checklist_esito_check;
alter table tasks.checklist add constraint checklist_esito_check check (
  (esito is null or esito in ('na', 'sospesa'))
  and (esito is null or fatta_at is null)
  and (esito is distinct from 'sospesa'
       or (char_length(btrim(coalesce(motivo, ''))) > 0 and char_length(btrim(coalesce(prossimo_passo, ''))) > 0))
  and (motivo is null or char_length(motivo) <= 500)
  and (prossimo_passo is null or char_length(prossimo_passo) <= 500)
);
comment on column tasks.checklist.esito is 'Risposta diversa da "fatta": na = non serve oggi, sospesa = in sospeso (con motivo e prossimo passo).';

alter table tasks.completamenti add column if not exists voci jsonb;
comment on column tasks.completamenti.voci is 'Voci della checklist com''erano al completamento (fatte, N/A, in sospeso con motivo e prossimo passo).';

-- Voci: chi e quando per spunta ed esito; una voce ha una sola risposta (l'ultima data).
create or replace function tasks_private.checklist_prima()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.creato_da := tasks_private.attore();
    new.creato_at := now();
    new.fatta_da := case when new.fatta_at is not null then tasks_private.attore() end;
    new.fatta_at := case when new.fatta_at is not null then now() end;
    new.esito_da := case when new.esito is not null then tasks_private.attore() end;
    new.esito_at := case when new.esito is not null then now() end;
  else
    new.task_id := old.task_id;
    new.creato_da := old.creato_da;
    new.creato_at := old.creato_at;
    -- In modalità silenziosa (azzeramento del giro, ripristino dall'annullo) i valori restano quelli passati.
    if not tasks_private.silenzioso() then
      if new.fatta_at is distinct from old.fatta_at then
        new.fatta_da := case when new.fatta_at is not null then tasks_private.attore() end;
        new.fatta_at := case when new.fatta_at is not null then now() end;
        if new.fatta_at is not null then
          new.esito := null;
        end if;
      end if;
      if new.esito is distinct from old.esito and new.esito is not null then
        new.fatta_at := null;
        new.fatta_da := null;
      end if;
      if new.esito is distinct from old.esito
         or new.motivo is distinct from old.motivo
         or new.prossimo_passo is distinct from old.prossimo_passo then
        new.esito_da := case when new.esito is not null then tasks_private.attore() end;
        new.esito_at := case when new.esito is not null then now() end;
      else
        new.esito_da := old.esito_da;
        new.esito_at := old.esito_at;
      end if;
    end if;
  end if;
  if new.esito is null then
    new.motivo := null;
    new.prossimo_passo := null;
    new.esito_at := null;
    new.esito_da := null;
  elsif new.esito = 'na' then
    new.motivo := nullif(btrim(coalesce(new.motivo, '')), '');
    new.prossimo_passo := null;
  else
    new.motivo := btrim(new.motivo);
    new.prossimo_passo := btrim(new.prossimo_passo);
  end if;
  new.testo := btrim(new.testo);
  return new;
end;
$$;

-- Voci della checklist di un'attività ancora senza risposta (né fatte, né N/A, né in sospeso).
create or replace function tasks_private.checklist_mancanti(p_task uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from tasks.checklist c where c.task_id = p_task and c.fatta_at is null and c.esito is null
$$;

-- Completamento bloccato finché la checklist obbligatoria ha voci senza risposta.
-- Scatta prima di trg_task_prima (che per le ricorrenti riporta subito lo stato ad aperto).
create or replace function tasks_private.task_checklist_completa()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mancano integer;
begin
  if tasks_private.silenzioso() or not new.checklist_obbligatoria then
    return new;
  end if;
  if tasks_private.tipo_stato(new.stato_id) = 'fatto' and tasks_private.tipo_stato(old.stato_id) is distinct from 'fatto' then
    v_mancano := tasks_private.checklist_mancanti(new.id);
    if v_mancano = 1 then
      raise exception 'Manca 1 voce della checklist: segnala fatta, N/A o in sospeso.' using errcode = 'P0001';
    elsif v_mancano > 1 then
      raise exception 'Mancano % voci della checklist: segna ognuna fatta, N/A o in sospeso.', v_mancano using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_task_checklist_completa on tasks.task;
create trigger trg_task_checklist_completa
  before update on tasks.task
  for each row execute function tasks_private.task_checklist_completa();

-- Ora di comparsa (scatta dopo trg_task_prima, che toglie la ricorrenza alle sottotask e sposta le ricorrenti
-- al giro dopo):
-- - senza ricorrenza non ha senso e si toglie;
-- - blocchi giornalieri con ora di comparsa chiusi in ritardo: trg_task_prima salta al primo giorno dopo oggi,
--   ma il blocco di oggi deve ancora esserci, quindi la scadenza torna a oggi (se oggi è un giorno del giro).
create or replace function tasks_private.task_ora_comparsa()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_oggi date := tasks_private.oggi();
  v_giorno date;
begin
  if new.ricorrenza_unita is null then
    new.ora_comparsa := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and not tasks_private.silenzioso()
     and new.ricorrenza_unita = 'day' and new.ora_comparsa is not null and new.padre_id is null
     and new.ultimo_completamento_at is distinct from old.ultimo_completamento_at and new.completata_at is null
     and old.scadenza is not null and new.scadenza > old.scadenza then
    v_giorno := new.scadenza - new.ricorrenza_intervallo;
    if v_giorno >= v_oggi and v_giorno > old.scadenza then
      if new.data_inizio is not null then
        new.data_inizio := new.data_inizio - new.ricorrenza_intervallo;
      end if;
      new.scadenza := v_giorno;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_task_prima_ora on tasks.task;
create trigger trg_task_prima_ora
  before insert or update on tasks.task
  for each row execute function tasks_private.task_ora_comparsa();

-- =====================================================================================================
-- crea_task: in più ora_comparsa? e checklist_obbligatoria?
-- =====================================================================================================

-- Crea un'attività con persone, osservatori, checklist, sottotask e collegamenti in un colpo solo.
-- p: { titolo, descrizione?, categoria_id?, sottocategoria_id?, stato_id?, priorita?, data_inizio?, scadenza?,
--      ora_scadenza?, stima_minuti?, ricorrenza_unita?, ricorrenza_intervallo?, ricorrenza_fine?, preavviso_giorni?,
--      ora_comparsa?, checklist_obbligatoria?,
--      personale?, in_sequenza?, conferma_tutti?, servizio?, link?, app_origine?, dati?, padre_id?, ordine?,
--      assegnatari?: uuid[], osservatori?: uuid[], checklist?: text[], sottotask?: p[],
--      collegamenti?: [{ app_slug, tipo, rif_id?, etichetta?, url? }] }
create or replace function tasks.crea_task(p jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_padre uuid := nullif(p ->> 'padre_id', '')::uuid;
  v_ordine double precision;
  v_categoria text;
  v_i integer := 0;
  x jsonb;
  u text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Dati attività non validi.' using errcode = '22023';
  end if;
  if coalesce(btrim(p ->> 'titolo'), '') = '' then
    raise exception 'Scrivi il titolo dell''attività.' using errcode = '22023';
  end if;

  if v_padre is not null then
    select categoria_id into v_categoria from tasks.task where id = v_padre;
    v_ordine := coalesce((p ->> 'ordine')::double precision,
                         (select coalesce(max(ordine), 0) + 1 from tasks.task where padre_id = v_padre));
  else
    v_ordine := coalesce((p ->> 'ordine')::double precision, extract(epoch from now()));
  end if;

  insert into tasks.task (
    padre_id, ordine, categoria_id, sottocategoria_id, titolo, descrizione, stato_id, priorita,
    data_inizio, scadenza, ora_scadenza, stima_minuti, ricorrenza_unita, ricorrenza_intervallo, ricorrenza_fine,
    preavviso_giorni, ora_comparsa, checklist_obbligatoria, personale, in_sequenza, conferma_tutti, servizio, link,
    app_origine, dati
  ) values (
    v_padre,
    v_ordine,
    coalesce(nullif(p ->> 'categoria_id', ''), v_categoria, 'generale'),
    nullif(p ->> 'sottocategoria_id', '')::uuid,
    btrim(p ->> 'titolo'),
    nullif(btrim(coalesce(p ->> 'descrizione', '')), ''),
    coalesce(nullif(p ->> 'stato_id', ''), tasks_private.primo_stato_aperto()),
    coalesce(nullif(p ->> 'priorita', ''), 'normale'),
    nullif(p ->> 'data_inizio', '')::date,
    nullif(p ->> 'scadenza', '')::date,
    nullif(p ->> 'ora_scadenza', '')::time,
    nullif(p ->> 'stima_minuti', '')::integer,
    nullif(p ->> 'ricorrenza_unita', ''),
    nullif(p ->> 'ricorrenza_intervallo', '')::integer,
    nullif(p ->> 'ricorrenza_fine', '')::date,
    nullif(p ->> 'preavviso_giorni', '')::integer,
    nullif(p ->> 'ora_comparsa', '')::time,
    coalesce((p ->> 'checklist_obbligatoria')::boolean, false),
    coalesce((p ->> 'personale')::boolean, false),
    coalesce((p ->> 'in_sequenza')::boolean, false),
    coalesce((p ->> 'conferma_tutti')::boolean, false),
    nullif(p ->> 'servizio', ''),
    nullif(btrim(coalesce(p ->> 'link', '')), ''),
    nullif(p ->> 'app_origine', ''),
    coalesce(case when jsonb_typeof(p -> 'dati') = 'object' then p -> 'dati' end, '{}'::jsonb)
  )
  returning id into v_id;

  for u in select jsonb_array_elements_text(coalesce(p -> 'assegnatari', '[]'::jsonb)) loop
    v_i := v_i + 1;
    insert into tasks.assegnatari (task_id, user_id, ordine) values (v_id, u::uuid, v_i) on conflict do nothing;
  end loop;

  for u in select jsonb_array_elements_text(coalesce(p -> 'osservatori', '[]'::jsonb)) loop
    insert into tasks.osservatori (task_id, user_id) values (v_id, u::uuid) on conflict do nothing;
  end loop;

  v_i := 0;
  for u in select jsonb_array_elements_text(coalesce(p -> 'checklist', '[]'::jsonb)) loop
    if btrim(u) <> '' then
      v_i := v_i + 1;
      insert into tasks.checklist (task_id, testo, ordine) values (v_id, u, v_i);
    end if;
  end loop;

  for x in select * from jsonb_array_elements(coalesce(p -> 'collegamenti', '[]'::jsonb)) loop
    insert into tasks.collegamenti (task_id, app_slug, tipo, rif_id, etichetta, url)
    values (v_id, x ->> 'app_slug', x ->> 'tipo', x ->> 'rif_id', x ->> 'etichetta', x ->> 'url')
    on conflict do nothing;
  end loop;

  if v_padre is null then
    v_i := 0;
    for x in select * from jsonb_array_elements(coalesce(p -> 'sottotask', '[]'::jsonb)) loop
      if coalesce(btrim(x ->> 'titolo'), '') <> '' then
        v_i := v_i + 1;
        perform tasks.crea_task(x || jsonb_build_object('padre_id', v_id, 'ordine', v_i, 'app_origine', p ->> 'app_origine'));
      end if;
    end loop;
  end if;

  return v_id;
end;
$$;

-- =====================================================================================================
-- Vista: le colonne nuove in coda (create or replace non permette di cambiare l'ordine di quelle che c'erano).
-- =====================================================================================================

create or replace view tasks.v_task
with (security_invoker = true) as
select t.id, t.radice_id, t.padre_id, t.ordine, t.categoria_id, t.sottocategoria_id, t.titolo, t.descrizione, t.stato_id, t.priorita,
       t.data_inizio, t.scadenza, t.ora_scadenza, t.stima_minuti, t.ricorrenza_unita, t.ricorrenza_intervallo, t.ricorrenza_fine,
       t.ricorrenza_giorno, t.preavviso_giorni, t.personale, t.in_sequenza, t.conferma_tutti, t.copertina_id, t.servizio, t.link,
       t.app_origine, t.dati, t.legacy_id, t.creato_da, t.creato_at, t.aggiornato_at, t.aggiornato_da, t.completata_at, t.completata_da,
       t.ultimo_completamento_at, t.archiviata_at, t.archiviata_da, t.archivio_motivo, t.automatizzata_da, t.eliminata_at, t.eliminata_da,
       s.tipo as stato_tipo,
       coalesce((
         select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'ordine', a.ordine, 'fatto_at', a.fatto_at,
                                             'assegnato_da', a.assegnato_da, 'assegnato_at', a.assegnato_at)
                          order by a.ordine, a.assegnato_at)
         from tasks.assegnatari a where a.task_id = t.id
       ), '[]'::jsonb) as assegnatari,
       coalesce((select array_agg(o.user_id) from tasks.osservatori o where o.task_id = t.id), '{}'::uuid[]) as osservatori,
       coalesce((select array_agg(d.dipende_da) from tasks.dipendenze d where d.task_id = t.id), '{}'::uuid[]) as dipende_da,
       st.n_sottotask,
       st.n_sottotask_fatte,
       ck.n_checklist,
       ck.n_checklist_fatte,
       cm.n_commenti,
       cm.ultimo_commento_at,
       case when exists (select 1 from tasks.osservatori o where o.task_id = t.id and o.user_id = auth.uid())
            then (select count(*)::integer from tasks.commenti c
                  where c.task_id = t.id and c.eliminato_at is null and c.autore is distinct from auth.uid()
                    and c.creato_at > coalesce((select l.letto_at from tasks.letture l where l.task_id = t.id and l.user_id = auth.uid()), '-infinity'::timestamptz))
            else 0 end as n_non_letti,
       (select count(*)::integer from tasks.allegati a where a.task_id = t.id and a.eliminato_at is null) as n_allegati,
       (select a.percorso from tasks.allegati a where a.id = t.copertina_id and a.eliminato_at is null) as copertina_percorso,
       coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'app_slug', g.app_slug, 'tipo', g.tipo, 'rif_id', g.rif_id,
                                                     'etichetta', g.etichetta, 'url', g.url) order by g.creato_at)
                 from tasks.collegamenti g where g.task_id = t.id), '[]'::jsonb) as collegamenti,
       (select count(*)::integer from tasks.completamenti k where k.task_id = t.id) as n_completamenti,
       t.attesa_motivo, t.attesa_dal, t.attesa_da, t.ricontrolla_il, t.esito, t.sostituita_da, t.rivista_at, t.rivista_da,
       t.ora_comparsa, t.checklist_obbligatoria, ck.n_checklist_risposte
from tasks.task t
join tasks.stati s on s.id = t.stato_id
left join lateral (
  select count(*)::integer as n_sottotask,
         count(*) filter (where ss.tipo = 'fatto')::integer as n_sottotask_fatte
  from tasks.task x join tasks.stati ss on ss.id = x.stato_id
  where x.padre_id = t.id and x.eliminata_at is null
) st on true
left join lateral (
  select count(*)::integer as n_checklist, count(*) filter (where c.fatta_at is not null)::integer as n_checklist_fatte,
         count(*) filter (where c.fatta_at is not null or c.esito is not null)::integer as n_checklist_risposte
  from tasks.checklist c where c.task_id = t.id
) ck on true
left join lateral (
  select count(*)::integer as n_commenti, max(c.creato_at) as ultimo_commento_at
  from tasks.commenti c where c.task_id = t.id and c.eliminato_at is null
) cm on true;

grant select on tasks.v_task to authenticated;

-- =====================================================================================================
-- Storico del giro: voci salvate al completamento, azzerate al nuovo giro, rimesse all'annullo.
-- =====================================================================================================

-- Al completamento (insert in completamenti da task_dopo, prima che il giro si azzeri) si fotografano le voci.
create or replace function tasks_private.completamenti_voci()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.voci is null then
    new.voci := (
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'testo', c.testo, 'ordine', c.ordine, 'fatta_at', c.fatta_at, 'fatta_da', c.fatta_da,
               'esito', c.esito, 'motivo', c.motivo, 'prossimo_passo', c.prossimo_passo,
               'esito_at', c.esito_at, 'esito_da', c.esito_da)
             order by c.ordine)
      from tasks.checklist c where c.task_id = new.task_id
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_completamenti_voci on tasks.completamenti;
create trigger trg_completamenti_voci
  before insert on tasks.completamenti
  for each row execute function tasks_private.completamenti_voci();

-- Nuovo giro di una ricorrente: oltre alle spunte (le toglie task_dopo) si tolgono N/A e in sospeso.
-- Scatta dopo trg_task_dopo.
create or replace function tasks_private.task_checklist_giro()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prima text := coalesce(current_setting('tasks.silenzioso', true), 'off');
begin
  if v_prima = 'on' then
    return null;
  end if;
  if new.ultimo_completamento_at is distinct from old.ultimo_completamento_at and new.ultimo_completamento_at is not null
     and new.completata_at is null and new.padre_id is null then
    perform set_config('tasks.silenzioso', 'on', true);
    update tasks.checklist c
       set esito = null, motivo = null, prossimo_passo = null, esito_at = null, esito_da = null
     where c.esito is not null and (c.task_id = new.id or c.task_id in (select id from tasks.task where padre_id = new.id));
    perform set_config('tasks.silenzioso', v_prima, true);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_task_dopo_checklist on tasks.task;
create trigger trg_task_dopo_checklist
  after update on tasks.task
  for each row execute function tasks_private.task_checklist_giro();

-- Annullo del completamento (tasks.annulla_completamento cancella l'ultimo): le voci tornano com'erano.
create or replace function tasks_private.completamenti_ripristina()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prima text := coalesce(current_setting('tasks.silenzioso', true), 'off');
begin
  if old.voci is null or jsonb_typeof(old.voci) <> 'array' then
    return null;
  end if;
  perform set_config('tasks.silenzioso', 'on', true);
  update tasks.checklist c
     set fatta_at = v.fatta_at, fatta_da = v.fatta_da, esito = v.esito, motivo = v.motivo,
         prossimo_passo = v.prossimo_passo, esito_at = v.esito_at, esito_da = v.esito_da
    from jsonb_to_recordset(old.voci) as v(id uuid, fatta_at timestamptz, fatta_da uuid, esito text, motivo text,
                                           prossimo_passo text, esito_at timestamptz, esito_da uuid)
   where c.id = v.id and c.task_id = old.task_id;
  perform set_config('tasks.silenzioso', v_prima, true);
  return null;
end;
$$;

drop trigger if exists trg_completamenti_ripristina on tasks.completamenti;
create trigger trg_completamenti_ripristina
  after delete on tasks.completamenti
  for each row execute function tasks_private.completamenti_ripristina();

-- Colonne esplicite: k.* si espandeva una volta sola e voci deve stare in coda.
create or replace view tasks.v_completamenti
with (security_invoker = true) as
select k.id, k.task_id, k.scadenza, k.completata_at, k.completata_da,
       t.titolo, t.categoria_id, t.sottocategoria_id, t.servizio, t.padre_id, t.radice_id, t.scadenza as scadenza_attuale,
       k.voci
from tasks.completamenti k
join tasks.task t on t.id = k.task_id;

grant select on tasks.v_completamenti to authenticated;

-- =====================================================================================================
-- google_applica: spuntata su Google con la checklist obbligatoria incompleta non si chiude (il resto dei
-- cambi passa e la sincronizzazione rimette "da fare" su Google, perché "fatta" non torna tra i cambi fatti).
-- =====================================================================================================

create or replace function tasks.google_applica(p_utente uuid, p_task uuid, p_cambi jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t tasks.task%rowtype;
  v_padre text;
  v_parte timestamptz;
  v_titolo text;
  v_scad date;
  v_ora time;
  v_fatta boolean;
  v_fatti jsonb := '{}'::jsonb;
begin
  if p_cambi is null or jsonb_typeof(p_cambi) <> 'object' then
    return v_fatti;
  end if;
  -- Persona disattivata: i suoi cambi su Google non toccano più le attività.
  if not exists (select 1 from public."User" u where u."authUserId" = p_utente and u."isActive") then
    return v_fatti;
  end if;
  select * into t from tasks.task where id = p_task for update;
  if not found or t.eliminata_at is not null or t.archiviata_at is not null then
    return v_fatti;
  end if;
  select a.fatto_at into v_parte from tasks.assegnatari a where a.task_id = p_task and a.user_id = p_utente;
  if not found then
    return v_fatti;
  end if;
  perform set_config('tasks.attore', p_utente::text, true);

  -- Eliminata su Google: nel cestino solo se è personale e sua (le altre sono anche di altri).
  if coalesce((p_cambi ->> 'elimina')::boolean, false) then
    if t.personale and t.creato_da = p_utente then
      update tasks.task set eliminata_at = now() where id = p_task;
      return jsonb_build_object('elimina', true);
    end if;
    return v_fatti;
  end if;

  if p_cambi ? 'titolo' then
    v_titolo := btrim(coalesce(p_cambi ->> 'titolo', ''));
    -- Le sottotask su Google si chiamano "Padre › Sotto".
    if t.padre_id is not null then
      select titolo into v_padre from tasks.task where id = t.padre_id;
      if starts_with(v_titolo, v_padre || ' › ') then
        v_titolo := btrim(substr(v_titolo, char_length(v_padre || ' › ') + 1));
      end if;
    end if;
    if char_length(v_titolo) between 1 and 300 and v_titolo is distinct from t.titolo then
      update tasks.task set titolo = v_titolo where id = p_task;
      v_fatti := v_fatti || jsonb_build_object('titolo', v_titolo);
    end if;
  end if;

  if p_cambi ? 'scadenza' or p_cambi ? 'ora' then
    v_scad := case when p_cambi ? 'scadenza' then nullif(p_cambi ->> 'scadenza', '')::date else t.scadenza end;
    v_ora := case when p_cambi ? 'ora' then nullif(p_cambi ->> 'ora', '')::time else t.ora_scadenza end;
    -- Le ricorrenti non restano senza scadenza.
    if v_scad is null and t.ricorrenza_unita is not null then
      v_scad := t.scadenza;
    end if;
    if v_scad is null then
      v_ora := null;
    end if;
    if v_scad is distinct from t.scadenza or v_ora is distinct from t.ora_scadenza then
      update tasks.task
         set scadenza = v_scad,
             ora_scadenza = v_ora,
             data_inizio = case when v_scad is not null and t.data_inizio > v_scad then v_scad else t.data_inizio end
       where id = p_task;
      v_fatti := v_fatti || jsonb_build_object('scadenza', v_scad, 'ora', to_char(v_ora, 'HH24:MI'));
    end if;
  end if;

  if p_cambi ? 'fatta' then
    v_fatta := (p_cambi ->> 'fatta')::boolean;
    if v_fatta then
      if t.checklist_obbligatoria and tasks_private.checklist_mancanti(p_task) > 0 then
        null; -- prima vanno segnate le voci della checklist (dall'app)
      elsif t.conferma_tutti and t.completata_at is null and v_parte is null then
        update tasks.assegnatari set fatto_at = now() where task_id = p_task and user_id = p_utente;
        v_fatti := v_fatti || jsonb_build_object('fatta', true);
      elsif not t.conferma_tutti and t.completata_at is null then
        -- Le ricorrenti passano alla prossima scadenza (trigger), come dall'app.
        update tasks.task set stato_id = (select id from tasks.stati where tipo = 'fatto' order by ordine limit 1) where id = p_task;
        v_fatti := v_fatti || jsonb_build_object('fatta', true);
      end if;
    elsif v_fatta is false then
      if t.completata_at is not null then
        perform tasks.annulla_completamento(p_task);
        v_fatti := v_fatti || jsonb_build_object('fatta', false);
      end if;
      if t.conferma_tutti and v_parte is not null then
        update tasks.assegnatari set fatto_at = null where task_id = p_task and user_id = p_utente;
        v_fatti := v_fatti || jsonb_build_object('fatta', false);
      end if;
    end if;
  end if;

  return v_fatti;
end;
$$;

-- Funzioni interne: le usano solo i trigger e google_applica (security definer), nessuno le chiama da fuori.
revoke execute on function tasks_private.checklist_mancanti(uuid), tasks_private.task_checklist_completa(),
  tasks_private.task_ora_comparsa(), tasks_private.completamenti_voci(), tasks_private.task_checklist_giro(),
  tasks_private.completamenti_ripristina() from public, anon, authenticated;
