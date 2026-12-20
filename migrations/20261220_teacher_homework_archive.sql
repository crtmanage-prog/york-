alter table public.homework add column if not exists teacher_archived_at timestamptz;

create or replace function public.track_teacher_homework_archive()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from 'assigned'
    or new.teacher_id is distinct from old.teacher_id
    or new.student_id is distinct from old.student_id
    or new.due_date is distinct from old.due_date then
    new.teacher_archived_at := null;
  elsif new.teacher_archived_at is distinct from old.teacher_archived_at then
    if auth.uid() is null or auth.uid() is distinct from old.teacher_id then
      raise exception 'Teacher required' using errcode = '42501';
    end if;
    if new.teacher_archived_at is not null then
      if new.due_date is null or new.due_date::date > (now() at time zone 'Europe/Moscow')::date - 14 then
        raise exception 'Homework must be overdue by 14 days';
      end if;
      new.teacher_archived_at := now();
    end if;
  end if;
  return new;
end;
$$;
create trigger homework_teacher_archive before insert or update on public.homework
for each row execute function public.track_teacher_homework_archive();
