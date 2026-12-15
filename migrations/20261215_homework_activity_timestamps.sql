alter table public.homework
  add column if not exists submitted_at timestamptz,
  add column if not exists reviewed_at timestamptz;

-- Existing records have no activity timestamps; use creation time as a stable fallback.
update public.homework
set submitted_at = coalesce(submitted_at, created_at)
where status in ('submitted', 'reviewed') and submitted_at is null;

update public.homework
set reviewed_at = coalesce(reviewed_at, created_at)
where status = 'reviewed' and reviewed_at is null;

create or replace function public.track_homework_activity_timestamps()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'submitted' and (
    tg_op = 'INSERT'
    or old.status is distinct from 'submitted'
    or new.submission_text is distinct from old.submission_text
    or new.submission_file_url is distinct from old.submission_file_url
    or new.submission_links is distinct from old.submission_links
  ) then
    new.submitted_at := now();
  end if;

  if new.status = 'reviewed' and (
    tg_op = 'INSERT'
    or old.status is distinct from 'reviewed'
    or new.grade is distinct from old.grade
    or new.teacher_feedback is distinct from old.teacher_feedback
  ) then
    new.reviewed_at := now();
  end if;

  return new;
end;
$$;

drop trigger if exists homework_track_activity_timestamps on public.homework;
create trigger homework_track_activity_timestamps
before insert or update on public.homework
for each row execute function public.track_homework_activity_timestamps();

create index if not exists homework_teacher_submitted_recent_idx
  on public.homework (teacher_id, submitted_at desc)
  where status = 'submitted';

create index if not exists homework_student_reviewed_recent_idx
  on public.homework (student_id, reviewed_at desc)
  where status = 'reviewed';