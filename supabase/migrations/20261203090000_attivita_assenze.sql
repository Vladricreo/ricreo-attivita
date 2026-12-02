-- =====================================================================================================
-- Assenze: giorni interi in cui una persona non c'è (ferie, permessi, trasferte, malattia).
--
-- - tasks.assenze: dal–al (compresi) con un motivo facoltativo. Le vedono tutte le persone attive, così ogni
--   app può mostrare chi non c'è; la segna ognuno per sé, un admin per tutti, un manager per chi segue.
-- - Ricorrenti: un giro che cadrebbe in un giorno in cui *tutte* le persone assegnate sono assenti passa al
--   primo giorno in cui almeno una c'è (per le giornaliere lavorative, il primo lavorativo). Vale al
--   completamento (giro dopo), nel rinnovo dei giri senza arretrati e quando si segna un'assenza che copre
--   un giro già in calendario. Le attività non ricorrenti non si spostano: le app mostrano un avviso.
-- =====================================================================================================

set lock_timeout = '5s';

create table if not exists tasks.assenze (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  dal date not null,
  al date not null,
  motivo text check (motivo is null or char_length(motivo) <= 200),
  creato_da uuid default auth.uid(),
  creato_at timestamptz not null default now(),
  constraint assenze_periodo_check check (al >= dal and al - dal <= 366)
);
create index if not exists assenze_user_idx on tasks.assenze (user_id, al desc);
create index if not exists assenze_periodo_idx on tasks.assenze (dal, al);
comment on table tasks.assenze is 'Giorni interi (dal–al) in cui una persona non c''è: le ricorrenti di chi è assente saltano quei giorni.';

-- Chi può segnare (o togliere) un'assenza per quella persona: lei stessa, un admin, il suo manager.
create or replace function tasks_private.puo_segnare_assenza(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select tasks_private.e_attivo() and (
    p_user = auth.uid()
    or tasks_private.e_admin()
    or (tasks_private.e_manager() and exists (
      select 1 from tasks.manager_persone m where m.manager_id = auth.uid() and m.persona_id = p_user
    ))
  )
$$;

-- Vero se la persona ha segnato un'assenza che copre quel giorno.
create or replace function tasks_private.assente(p_user uuid, p_giorno date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from tasks.assenze a where a.user_id = p_user and p_giorno between a.dal and a.al)
$$;

-- Vero se l'attività ha persone assegnate e sono tutte assenti quel giorno.
create or replace function tasks_private.tutti_assenti(p_task uuid, p_giorno date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from tasks.assegnatari a where a.task_id = p_task)
     and not exists (
       select 1 from tasks.assegnatari a
       where a.task_id = p_task and not tasks_private.assente(a.user_id, p_giorno)
     )
$$;

-- Primo giorno da p_giorno in poi (compreso) in cui almeno una persona assegnata c'è; con p_lavorativi
-- anche lavorativo. Al massimo un anno avanti.
create or replace function tasks_private.primo_giorno_presente(p_task uuid, p_giorno date, p_lavorativi boolean)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v date := p_giorno;
begin
  if p_giorno is null then
    return null;
  end if;
  while v < p_giorno + 400
        and ((p_lavorativi and not tasks_private.giorno_lavorativo(v)) or tasks_private.tutti_assenti(p_task, v)) loop
    v := v + 1;
  end loop;
  return v;
end;
$$;

-- Testo pulito; chi l'ha segnata e quando non cambiano.
create or replace function tasks_private.assenze_prima()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.motivo := nullif(btrim(new.motivo), '');
  if tg_op = 'UPDATE' then
    new.creato_da := old.creato_da;
    new.creato_at := old.creato_at;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_assenze_prima on tasks.assenze;
create trigger trg_assenze_prima
  before insert or update on tasks.assenze
  for each row execute function tasks_private.assenze_prima();

-- Segnata (o allungata) un'assenza: le ricorrenti aperte di quella persona con il giro in quei giorni, se
-- nessun altro assegnato c'è, passano al primo giorno utile. In silenzio: niente notifiche di modifica.
create or replace function tasks_private.assenze_dopo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prima text := coalesce(current_setting('tasks.silenzioso', true), 'off');
  t record;
  v_giorno date;
begin
  for t in
    select x.id, x.scadenza, x.giorni_lavorativi, x.ricorrenza_fine from tasks.task x
    where x.ricorrenza_unita is not null and x.padre_id is null and x.completata_at is null
      and x.eliminata_at is null and x.archiviata_at is null
      and x.scadenza between new.dal and new.al
      and exists (select 1 from tasks.assegnatari a where a.task_id = x.id and a.user_id = new.user_id)
    for update skip locked
  loop
    v_giorno := tasks_private.primo_giorno_presente(t.id, t.scadenza, t.giorni_lavorativi);
    if v_giorno = t.scadenza or (t.ricorrenza_fine is not null and v_giorno > t.ricorrenza_fine) then
      continue;
    end if;
    perform set_config('tasks.silenzioso', 'on', true);
    update tasks.task
       set scadenza = v_giorno,
           data_inizio = case when data_inizio is not null then data_inizio + (v_giorno - t.scadenza) end
     where id = t.id;
    perform set_config('tasks.silenzioso', v_prima, true);
  end loop;
  return null;
end;
$$;

drop trigger if exists trg_assenze_dopo on tasks.assenze;
create trigger trg_assenze_dopo
  after insert or update of dal, al, user_id on tasks.assenze
  for each row execute function tasks_private.assenze_dopo();

-- Giro dopo un completamento (o scadenza spostata) di una ricorrente: se tutte le persone assegnate sono
-- assenti quel giorno, passa al primo in cui almeno una c'è. Scatta dopo trg_task_prima_ricorrenza (ordine
-- alfabetico dei nomi), quindi vede già la scadenza portata al giorno lavorativo.
create or replace function tasks_private.task_salta_assenze()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_giorno date;
begin
  if tg_op <> 'UPDATE' or new.ricorrenza_unita is null or new.padre_id is not null or new.scadenza is null
     or new.scadenza is not distinct from old.scadenza or tasks_private.silenzioso() then
    return new;
  end if;
  v_giorno := tasks_private.primo_giorno_presente(new.id, new.scadenza, new.giorni_lavorativi);
  if v_giorno <> new.scadenza and (new.ricorrenza_fine is null or v_giorno <= new.ricorrenza_fine) then
    if new.data_inizio is not null then
      new.data_inizio := new.data_inizio + (v_giorno - new.scadenza);
    end if;
    new.scadenza := v_giorno;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_task_prima_salta_assenze on tasks.task;
create trigger trg_task_prima_salta_assenze
  before update on tasks.task
  for each row execute function tasks_private.task_salta_assenze();

-- Come in 20261201090000_attivita_giorni_lavorativi.sql, in più il giro rinnovato salta i giorni in cui
-- tutte le persone assegnate sono assenti.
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
    v_giorno := tasks_private.primo_giorno_presente(t.id, v_giorno, t.giorni_lavorativi);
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
revoke execute on function tasks_private.puo_segnare_assenza(uuid), tasks_private.assente(uuid, date),
  tasks_private.tutti_assenti(uuid, date), tasks_private.primo_giorno_presente(uuid, date, boolean),
  tasks_private.assenze_prima(), tasks_private.assenze_dopo(), tasks_private.task_salta_assenze()
  from public, anon;
revoke execute on function tasks_private.assenze_prima(), tasks_private.assenze_dopo(), tasks_private.task_salta_assenze() from authenticated;
-- Le policy la chiamano con i permessi di chi scrive.
grant execute on function tasks_private.puo_segnare_assenza(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Permessi
-- ---------------------------------------------------------------------------------------------------
grant select, insert, update, delete on tasks.assenze to authenticated;
grant all on tasks.assenze to service_role;
alter table tasks.assenze enable row level security;

drop policy if exists assenze_lettura on tasks.assenze;
create policy assenze_lettura on tasks.assenze for select to authenticated
  using ((select tasks_private.e_attivo()));

drop policy if exists assenze_inserimento on tasks.assenze;
create policy assenze_inserimento on tasks.assenze for insert to authenticated
  with check (creato_da = (select auth.uid()) and tasks_private.puo_segnare_assenza(user_id));

drop policy if exists assenze_modifica on tasks.assenze;
create policy assenze_modifica on tasks.assenze for update to authenticated
  using (tasks_private.puo_segnare_assenza(user_id))
  with check (tasks_private.puo_segnare_assenza(user_id));

drop policy if exists assenze_eliminazione on tasks.assenze;
create policy assenze_eliminazione on tasks.assenze for delete to authenticated
  using (tasks_private.puo_segnare_assenza(user_id));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'tasks' and tablename = 'assenze'
     ) then
    alter publication supabase_realtime add table tasks.assenze;
  end if;
end;
$$;
