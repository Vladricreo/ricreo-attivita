-- =====================================================================================================
-- Check-in: "ci sto lavorando adesso".
--
-- - tasks.checkin: una riga per persona (al massimo un'attività alla volta): fare check-in su un'altra
--   attività sposta quello di prima. Più persone possono essere in check-in sulla stessa attività.
-- - Si fa (e si toglie) solo con tasks.checkin(p_task, p_si): chi vede l'attività, solo per sé, solo su
--   attività aperte. Se era in attesa riparte; se era "da iniziare" passa al primo stato "in corso".
-- - Finisce da solo quando l'attività si completa (anche un giro di una ricorrente), si chiude senza farla,
--   va nel cestino o in attesa, e quando la persona segna la sua parte come fatta.
-- - v_task.checkin: chi è in check-in e da quando ([{user_id, dal}]).
-- =====================================================================================================

set lock_timeout = '5s';

create table if not exists tasks.checkin (
  user_id uuid primary key references auth.users (id) on delete cascade,
  task_id uuid not null references tasks.task (id) on delete cascade,
  dal timestamptz not null default now()
);
create index if not exists checkin_task_idx on tasks.checkin (task_id);
comment on table tasks.checkin is 'Chi sta facendo adesso quale attività (una per persona). Si scrive solo con tasks.checkin().';

alter table tasks.checkin enable row level security;

drop policy if exists checkin_lettura on tasks.checkin;
create policy checkin_lettura on tasks.checkin for select to authenticated
  using (task_id in (select tasks_private.task_visibili()));

grant select on tasks.checkin to authenticated;
grant all on tasks.checkin to service_role;

-- Check-in (p_si) o check-out della persona collegata su un'attività.
create or replace function tasks.checkin(p_task uuid, p_si boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  t tasks.task%rowtype;
  v_attivo text;
begin
  if v_me is null or not tasks_private.e_attivo() or not tasks_private.puo_vedere(p_task) then
    raise exception 'Non hai accesso a questa attività.' using errcode = '42501';
  end if;

  if not p_si then
    delete from tasks.checkin where user_id = v_me and task_id = p_task;
    if found then
      perform tasks_private.scrivi_storico(p_task, 'checkout');
    end if;
    return;
  end if;

  select * into t from tasks.task where id = p_task for update;
  if not found or t.eliminata_at is not null then
    raise exception 'Attività non trovata: ricarica la pagina.' using errcode = 'P0002';
  end if;
  if t.completata_at is not null or t.archiviata_at is not null then
    raise exception 'Attività già chiusa.' using errcode = 'P0001';
  end if;
  if exists (select 1 from tasks.checkin c where c.user_id = v_me and c.task_id = p_task) then
    return;
  end if;

  -- Ci si lavora: non aspetta più e, se era da iniziare, è in corso.
  if t.attesa_motivo is not null then
    update tasks.task set attesa_motivo = null, ricontrolla_il = null where id = p_task;
  end if;
  if tasks_private.tipo_stato(t.stato_id) = 'aperto' then
    v_attivo := (select s.id from tasks.stati s where s.tipo = 'attivo' order by s.ordine limit 1);
    if v_attivo is not null then
      update tasks.task set stato_id = v_attivo where id = p_task;
    end if;
  end if;

  insert into tasks.checkin (user_id, task_id, dal) values (v_me, p_task, now())
  on conflict (user_id) do update set task_id = excluded.task_id, dal = excluded.dal;
  perform tasks_private.scrivi_storico(p_task, 'checkin');
end;
$$;

revoke all on function tasks.checkin(uuid, boolean) from public, anon;
grant execute on function tasks.checkin(uuid, boolean) to authenticated;

-- Attività completata (o un giro fatto), chiusa senza farla, nel cestino o in attesa: nessuno ci lavora più.
create or replace function tasks_private.task_checkin_fine()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.completata_at is not null and old.completata_at is null)
     or new.ultimo_completamento_at is distinct from old.ultimo_completamento_at
     or (new.archiviata_at is not null and old.archiviata_at is null)
     or (new.eliminata_at is not null and old.eliminata_at is null)
     or (new.attesa_motivo is not null and old.attesa_motivo is null) then
    delete from tasks.checkin where task_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_task_checkin_fine on tasks.task;
create trigger trg_task_checkin_fine
  after update on tasks.task
  for each row execute function tasks_private.task_checkin_fine();

-- "Ho fatto la mia parte": il check-in di quella persona finisce.
create or replace function tasks_private.assegnatari_checkin_fine()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.fatto_at is not null and old.fatto_at is null then
    delete from tasks.checkin where task_id = new.task_id and user_id = new.user_id;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_assegnatari_checkin_fine on tasks.assegnatari;
create trigger trg_assegnatari_checkin_fine
  after update of fatto_at on tasks.assegnatari
  for each row execute function tasks_private.assegnatari_checkin_fine();

revoke execute on function tasks_private.task_checkin_fine(), tasks_private.assegnatari_checkin_fine() from public, anon, authenticated;

-- Tempo reale: un check-in cambiato ricarica le attività.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'tasks' and tablename = 'checkin'
     ) then
    alter publication supabase_realtime add table tasks.checkin;
  end if;
end;
$$;

-- =====================================================================================================
-- Vista: checkin in coda (create or replace non permette di cambiare l'ordine delle colonne che c'erano).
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
                 where x.task_id = t.id), '{}'::uuid[]) as tag_ids,
       coalesce((select jsonb_agg(jsonb_build_object('user_id', c.user_id, 'dal', c.dal) order by c.dal)
                 from tasks.checkin c where c.task_id = t.id), '[]'::jsonb) as checkin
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
