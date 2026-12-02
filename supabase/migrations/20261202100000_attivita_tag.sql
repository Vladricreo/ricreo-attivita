-- =====================================================================================================
-- Tag delle attività: etichette colorate condivise tra tutte le app, più di una per attività.
-- Chi è attivo crea un tag (anche al volo mentre lo mette); rinominarlo, cambiarne il colore, archiviarlo
-- o eliminarlo spetta ad admin e manager (per ripulire i doppioni).
-- =====================================================================================================

create table if not exists tasks.tag (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  colore text not null default 'slate',
  ordine integer not null default 0,
  archiviato_at timestamptz,
  creato_da uuid default auth.uid() references auth.users (id) on delete set null,
  creato_at timestamptz not null default now(),
  constraint tag_nome_check check (char_length(btrim(nome)) between 1 and 30),
  constraint tag_colore_check check (colore in ('slate', 'red', 'orange', 'amber', 'yellow', 'lime', 'emerald', 'teal', 'sky', 'blue', 'indigo', 'violet', 'fuchsia', 'pink'))
);
comment on table tasks.tag is 'Etichette libere delle attività (badge colorati). Il nome è unico senza badare a maiuscole e spazi.';
create unique index if not exists tag_nome_unico on tasks.tag (lower(btrim(nome)));

-- Quali tag ha un'attività: valgono le regole dell'attività, come per assegnatari e osservatori.
create table if not exists tasks.task_tag (
  task_id uuid not null references tasks.task (id) on delete cascade,
  tag_id uuid not null references tasks.tag (id) on delete cascade,
  creato_at timestamptz not null default now(),
  primary key (task_id, tag_id)
);
create index if not exists task_tag_tag_idx on tasks.task_tag (tag_id);

alter table tasks.tag enable row level security;
alter table tasks.task_tag enable row level security;

drop policy if exists tag_lettura on tasks.tag;
create policy tag_lettura on tasks.tag for select to authenticated
  using ((select tasks_private.e_attivo()));
drop policy if exists tag_creazione on tasks.tag;
create policy tag_creazione on tasks.tag for insert to authenticated
  with check ((select tasks_private.e_attivo()) and creato_da = (select auth.uid()));
drop policy if exists tag_modifica on tasks.tag;
create policy tag_modifica on tasks.tag for update to authenticated
  using ((select tasks_private.e_attivo()) and ((select tasks_private.e_admin()) or (select tasks_private.e_manager())))
  with check ((select tasks_private.e_attivo()) and ((select tasks_private.e_admin()) or (select tasks_private.e_manager())));
drop policy if exists tag_eliminazione on tasks.tag;
create policy tag_eliminazione on tasks.tag for delete to authenticated
  using ((select tasks_private.e_attivo()) and ((select tasks_private.e_admin()) or (select tasks_private.e_manager())));

drop policy if exists task_tag_tutto on tasks.task_tag;
create policy task_tag_tutto on tasks.task_tag for all to authenticated
  using (task_id in (select tasks_private.task_visibili()))
  with check (task_id in (select tasks_private.task_visibili()));

grant select, insert, update, delete on tasks.tag, tasks.task_tag to authenticated;
grant all on tasks.tag, tasks.task_tag to service_role;

-- Tempo reale: cambiano i tag di un'attività → si ricaricano le attività; cambia un tag → le anagrafiche.
do $$
declare
  v_tab text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_tab in array array['tag', 'task_tag'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'tasks' and tablename = v_tab) then
        execute format('alter publication supabase_realtime add table tasks.%I', v_tab);
      end if;
    end loop;
  end if;
end $$;

-- =====================================================================================================
-- Vista: tag_ids in coda (create or replace non permette di cambiare l'ordine delle colonne che c'erano).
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
       t.ora_comparsa, t.checklist_obbligatoria, ck.n_checklist_risposte, t.giorni_lavorativi, t.senza_arretrati,
       coalesce((select array_agg(x.tag_id order by g.ordine, g.nome) from tasks.task_tag x join tasks.tag g on g.id = x.tag_id
                 where x.task_id = t.id), '{}'::uuid[]) as tag_ids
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
