alter table public.homework add column if not exists assignment_edited_at timestamptz;

create or replace function public.track_assignment_edit()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' then
    new.assignment_edited_at := null;
  elsif (new.title,new.description,new.due_date,new.attachment_file_url)
    is distinct from (old.title,old.description,old.due_date,old.attachment_file_url) then
    if old.status is distinct from 'assigned' or new.status is distinct from 'assigned'
       or auth.uid() is null or auth.uid() is distinct from old.teacher_id
       or new.teacher_id is distinct from old.teacher_id or new.student_id is distinct from old.student_id then
      raise exception 'Cannot edit this homework' using errcode = '42501';
    end if;
    new.assignment_edited_at := clock_timestamp();
  else
    new.assignment_edited_at := old.assignment_edited_at;
  end if;
  return new;
end;
$$;
drop trigger if exists homework_assignment_edit on public.homework;
create trigger homework_assignment_edit before insert or update on public.homework
for each row execute function public.track_assignment_edit();
