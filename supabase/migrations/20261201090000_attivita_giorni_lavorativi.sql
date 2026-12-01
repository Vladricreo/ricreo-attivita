-- =====================================================================================================
-- Ricorrenti nei giorni lavorativi e giri che ripartono da capo.
-- - giorni_lavorativi (solo giornaliere): le occorrenze cadono dal lunedì al venerdì, saltando le feste
--   nazionali italiane (la festa del patrono no: cambia da città a città).
-- - senza_arretrati: un giro rimasto aperto oltre la sua scadenza non resta tra le scadute; il giro del
--   Planner (tasks.rinnova_giri, ogni ora con la secret key) lo registra in tasks.giri_non_chiusi con le voci
--   com'erano, azzera checklist, sottotask e parti e lo porta al primo giorno del giro da oggi in poi.
--   Pensato per le checklist del turno: il giorno dopo (o al rientro da ferie) si riparte puliti.
-- =====================================================================================================

alter table tasks.task add column if not exists giorni_lavorativi boolean not null default false;
alter table tasks.task add column if not exists senza_arretrati boolean not null default false;
alter table tasks.task drop constraint if exists task_giorni_lavorativi_check;
alter table tasks.task add constraint task_giorni_lavorativi_check check (not giorni_lavorativi or ricorrenza_unita = 'day');
alter table tasks.task drop constraint if exists task_senza_arretrati_check;
alter table tasks.task add constraint task_senza_arretrati_check check (not senza_arretrati or ricorrenza_unita is not null);
comment on column tasks.task.giorni_lavorativi is 'Giornaliere: solo dal lunedì al venerdì, escluse le feste nazionali italiane.';
comment on column tasks.task.senza_arretrati is 'Ricorrenti: un giro non chiuso entro la scadenza riparte da capo al giro successivo (tasks.rinnova_giri).';

-- Feste nazionali italiane (Pasquetta compresa; il 4 ottobre è di nuovo festa dal 2026).
create or replace function tasks_private.festa_nazionale(p date)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  y integer := extract(year from p)::integer;
  a integer := y % 19;
  b integer := y / 100;
  c integer := y % 100;
  h integer;
  l integer;
  m integer;
  v_pasqua date;
begin
  if to_char(p, 'MM-DD') in ('01-01', '01-06', '04-25', '05-01', '06-02', '08-15', '11-01', '12-08', '12-25', '12-26')
     or (to_char(p, 'MM-DD') = '10-04' and y >= 2026) then
    return true;
  end if;
  -- Pasqua (calcolo gregoriano anonimo), poi il lunedì dopo.
  h := (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30;
  l := (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7;
  m := (a + 11 * h + 22 * l) / 451;
  v_pasqua := make_date(y, (h + l - 7 * m + 114) / 31, (h + l - 7 * m + 114) % 31 + 1);
  return p = v_pasqua + 1;
end;
$$;

-- Lunedì-venerdì e non festa nazionale.
create or replace function tasks_private.giorno_lavorativo(p date)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select extract(isodow from p) < 6 and not tasks_private.festa_nazionale(p)
$$;

-- Primo giorno lavorativo da p in poi (p compreso).
create or replace function tasks_private.primo_lavorativo(p date)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v date := p;
begin
  while not tasks_private.giorno_lavorativo(v) loop
    v := v + 1;
  end loop;
  return v;
end;
$$;

-- Le opzioni valgono solo dove hanno senso; le giornaliere lavorative non scadono mai di sabato, domenica o festa.
-- Scatta dopo trg_task_prima, trg_task_prima_attesa e trg_task_prima_ora (ordine alfabetico dei nomi), quindi
-- vede già la scadenza del giro dopo un completamento.
create or replace function tasks_private.task_ricorrenza()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_giorno date;
begin
  if new.ricorrenza_unita is null or new.padre_id is not null then
    new.senza_arretrati := false;
  end if;
  if new.ricorrenza_unita is distinct from 'day' or new.padre_id is not null then
    new.giorni_lavorativi := false;
  end if;
  if new.giorni_lavorativi and new.scadenza is not null and not tasks_private.silenzioso() then
    v_giorno := tasks_private.primo_lavorativo(new.scadenza);
    if v_giorno <> new.scadenza then
      if new.data_inizio is not null then
        new.data_inizio := new.data_inizio + (v_giorno - new.scadenza);
      end if;
      new.scadenza := v_giorno;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_task_prima_ricorrenza on tasks.task;
create trigger trg_task_prima_ricorrenza
  before insert or update on tasks.task
  for each row execute function tasks_private.task_ricorrenza();

-- =====================================================================================================
-- Giri non chiusi
-- =====================================================================================================

create table if not exists tasks.giri_non_chiusi (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references tasks.task (id) on delete cascade,
  scadenza date not null,
  voci jsonb,
  registrato_at timestamptz not null default now()
);
create index if not exists giri_non_chiusi_task_idx on tasks.giri_non_chiusi (task_id, scadenza desc);
create index if not exists giri_non_chiusi_data_idx on tasks.giri_non_chiusi (scadenza desc);
comment on table tasks.giri_non_chiusi is 'Giri di una ricorrente "senza arretrati" rimasti aperti oltre la scadenza: voci com''erano a fine giornata.';

alter table tasks.giri_non_chiusi enable row level security;
drop policy if exists giri_non_chiusi_lettura on tasks.giri_non_chiusi;
create policy giri_non_chiusi_lettura on tasks.giri_non_chiusi for select to authenticated
  using (task_id in (select tasks_private.task_visibili()));
grant select on tasks.giri_non_chiusi to authenticated;
grant all on tasks.giri_non_chiusi to service_role;

-- Porta al giro di oggi (o al primo dopo) le ricorrenti "senza arretrati" rimaste aperte: registra il giro
-- lasciato aperto, azzera voci, sottotask e parti, sposta la scadenza. Da chiamare con la secret key a ogni
-- giro del Planner; restituisce quante attività ha rinnovato.
create or replace function tasks.rinnova_giri()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_oggi date := tasks_private.oggi();
  v_prima text := coalesce(current_setting('tasks.silenzioso', true), 'off');
  v_n integer := 0;
  v_giorno date;
  t tasks.task%rowtype;
begin
  for t in
    select * from tasks.task x
    where x.senza_arretrati and x.ricorrenza_unita is not null and x.padre_id is null
      and x.scadenza < v_oggi and x.completata_at is null
      and x.eliminata_at is null and x.archiviata_at is null
    for update skip locked
  loop
    v_giorno := t.scadenza;
    while v_giorno < v_oggi loop
      v_giorno := tasks_private.prossima_data(v_giorno, t.ricorrenza_unita, t.ricorrenza_intervallo, t.ricorrenza_giorno);
    end loop;
    if t.giorni_lavorativi then
      v_giorno := tasks_private.primo_lavorativo(v_giorno);
    end if;
    -- Ultimo giro prima della data di fine: non c'è un giro dopo, resta aperto come un'attività normale.
    if t.ricorrenza_fine is not null and v_giorno > t.ricorrenza_fine then
      continue;
    end if;

    insert into tasks.giri_non_chiusi (task_id, scadenza, voci)
    values (t.id, t.scadenza, (
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'testo', c.testo, 'ordine', c.ordine, 'fatta_at', c.fatta_at, 'fatta_da', c.fatta_da,
               'esito', c.esito, 'motivo', c.motivo, 'prossimo_passo', c.prossimo_passo,
               'esito_at', c.esito_at, 'esito_da', c.esito_da)
             order by c.ordine)
      from tasks.checklist c where c.task_id = t.id
    ));
    perform tasks_private.scrivi_storico(t.id, 'giro_non_chiuso', jsonb_build_object('scadenza', t.scadenza, 'prossima', v_giorno));

    perform set_config('tasks.silenzioso', 'on', true);
    update tasks.task
       set scadenza = v_giorno,
           data_inizio = case when data_inizio is not null then data_inizio + (v_giorno - t.scadenza) end
     where id = t.id;
    update tasks.task s set stato_id = tasks_private.primo_stato_aperto(), completata_at = null, completata_da = null
     where s.padre_id = t.id and tasks_private.tipo_stato(s.stato_id) = 'fatto';
    update tasks.checklist c
       set fatta_at = null, fatta_da = null, esito = null, motivo = null, prossimo_passo = null, esito_at = null, esito_da = null
     where (c.fatta_at is not null or c.esito is not null)
       and (c.task_id = t.id or c.task_id in (select id from tasks.task where padre_id = t.id));
    update tasks.assegnatari a set fatto_at = null
     where a.fatto_at is not null and (a.task_id = t.id or a.task_id in (select id from tasks.task where padre_id = t.id));
    perform set_config('tasks.silenzioso', v_prima, true);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

revoke execute on function tasks.rinnova_giri() from public, anon, authenticated;
grant execute on function tasks.rinnova_giri() to service_role;
revoke execute on function tasks_private.task_ricorrenza() from public, anon, authenticated;

-- =====================================================================================================
-- crea_task: in più giorni_lavorativi? e senza_arretrati?
-- =====================================================================================================

-- Crea un'attività con persone, osservatori, checklist, sottotask e collegamenti in un colpo solo.
-- p: { titolo, descrizione?, categoria_id?, sottocategoria_id?, stato_id?, priorita?, data_inizio?, scadenza?,
--      ora_scadenza?, stima_minuti?, ricorrenza_unita?, ricorrenza_intervallo?, ricorrenza_fine?, preavviso_giorni?,
--      ora_comparsa?, checklist_obbligatoria?, giorni_lavorativi?, senza_arretrati?,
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
    preavviso_giorni, ora_comparsa, checklist_obbligatoria, giorni_lavorativi, senza_arretrati, personale, in_sequenza,
    conferma_tutti, servizio, link, app_origine, dati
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
    coalesce((p ->> 'giorni_lavorativi')::boolean, false),
    coalesce((p ->> 'senza_arretrati')::boolean, false),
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
       t.ora_comparsa, t.checklist_obbligatoria, ck.n_checklist_risposte, t.giorni_lavorativi, t.senza_arretrati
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
