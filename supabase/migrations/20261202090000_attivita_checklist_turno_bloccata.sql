-- =====================================================================================================
-- Checklist del turno bloccate.
-- Con "si chiude solo con la checklist completa" (checklist_obbligatoria) chi fa l'attività risponde alle voci
-- (fatta, N/A, in sospeso) ma non le cambia: aggiungere, togliere, riscrivere o spostare voci, spegnere l'obbligo,
-- cambiare la ripetizione o chiuderla senza farla restano a chi può eliminarla (chi l'ha creata, admin, manager
-- che la vede: tasks_private.puo_eliminare). Job e secret key (auth.uid() nullo) e modalità silenziosa passano.
-- =====================================================================================================

-- Voci: struttura bloccata, risposte libere.
create or replace function tasks_private.checklist_struttura()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task uuid := case when tg_op = 'DELETE' then old.task_id else new.task_id end;
begin
  if auth.uid() is null or tasks_private.silenzioso()
     or not exists (select 1 from tasks.task t where t.id = v_task and t.checklist_obbligatoria)
     or tasks_private.puo_eliminare(v_task) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Le voci di questa checklist le aggiunge solo un manager.' using errcode = '42501';
  elsif tg_op = 'DELETE' then
    raise exception 'Le voci di questa checklist le toglie solo un manager.' using errcode = '42501';
  elsif new.testo is distinct from old.testo or new.ordine is distinct from old.ordine then
    raise exception 'Testo e ordine delle voci di questa checklist li cambia solo un manager.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_checklist_struttura on tasks.checklist;
create trigger trg_checklist_struttura
  before insert or update or delete on tasks.checklist
  for each row execute function tasks_private.checklist_struttura();

-- Attività: le impostazioni del giro restano al manager. Il nome fa scattare questo trigger per primo, quando
-- new contiene ancora solo quello che ha mandato la persona.
create or replace function tasks_private.task_blocco_turno()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or tasks_private.silenzioso() or not old.checklist_obbligatoria then
    return new;
  end if;
  if (new.checklist_obbligatoria, new.ricorrenza_unita, new.ricorrenza_intervallo, new.ricorrenza_fine, new.preavviso_giorni,
      new.ora_comparsa, new.giorni_lavorativi, new.senza_arretrati, new.archiviata_at is null)
     is distinct from
     (old.checklist_obbligatoria, old.ricorrenza_unita, old.ricorrenza_intervallo, old.ricorrenza_fine, old.preavviso_giorni,
      old.ora_comparsa, old.giorni_lavorativi, old.senza_arretrati, old.archiviata_at is null)
     and not tasks_private.puo_eliminare(old.id) then
    raise exception 'Le impostazioni di questa checklist del turno le cambia solo un manager.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_task_blocco_turno on tasks.task;
create trigger trg_task_blocco_turno
  before update on tasks.task
  for each row execute function tasks_private.task_blocco_turno();

revoke execute on function tasks_private.checklist_struttura(), tasks_private.task_blocco_turno() from public, anon, authenticated;
