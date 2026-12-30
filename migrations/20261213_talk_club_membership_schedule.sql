-- Talk Club membership is separate from a student's primary SOLO/CREW format.
-- Apply manually to the test database first; do not run against production yet.

create table if not exists public.talk_club_memberships (
  group_id uuid not null references public.groups(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  lead_id uuid references public.talk_club_leads(id) on delete set null,
  start_date date not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (group_id, student_id)
);

create index if not exists talk_club_memberships_student_idx
  on public.talk_club_memberships (student_id, active);

alter table public.talk_club_memberships enable row level security;
drop policy if exists talk_club_memberships_admin_all on public.talk_club_memberships;
create policy talk_club_memberships_admin_all on public.talk_club_memberships
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
grant select, insert, update, delete on public.talk_club_memberships to authenticated;

alter table public.lessons
  add column if not exists group_id uuid references public.groups(id) on delete set null;
create index if not exists lessons_group_schedule_idx
  on public.lessons (group_id, lesson_date)
  where group_id is not null;

-- Preserve existing Talk Club assignments made by the previous workflow.
insert into public.talk_club_memberships (group_id, student_id, lead_id, start_date)
select l.assigned_group_id, l.linked_student_id, l.id,
       coalesce(l.first_meeting_date, (l.created_at at time zone 'Europe/Moscow')::date)
from public.talk_club_leads l
where l.assigned_group_id is not null and l.linked_student_id is not null
on conflict (group_id, student_id) do nothing;

-- Keep existing rosters for groups already explicitly marked as Talk Club.
insert into public.talk_club_memberships (group_id, student_id, start_date)
select p.group_id, p.id, (now() at time zone 'Europe/Moscow')::date
from public.profiles p
join public.groups g on g.id = p.group_id and g.is_talk_club
where p.role = 'student' and p.student_status = 'active'
  and p.id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid
on conflict (group_id, student_id) do nothing;

create or replace function public.admin_set_group_talk_club(
  p_group_id uuid,
  p_is_talk_club boolean
)
returns public.groups
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_group public.groups;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  ) then
    raise exception 'Недостаточно прав для изменения группы.' using errcode = '42501';
  end if;

  update public.groups g set is_talk_club = p_is_talk_club
  where g.id = p_group_id
  returning g.* into v_group;
  if not found then raise exception 'Группа не найдена.' using errcode = 'P0002'; end if;

  if p_is_talk_club then
    insert into public.talk_club_memberships (group_id, student_id, start_date)
    select v_group.id, p.id, (now() at time zone 'Europe/Moscow')::date
    from public.profiles p
    where p.group_id = v_group.id and p.role = 'student' and p.student_status = 'active'
      and p.id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid
    on conflict (group_id, student_id) do nothing;
  elsif exists (
    select 1 from public.talk_club_memberships m
    where m.group_id = v_group.id and m.active
  ) then
    raise exception 'Нельзя снять метку Talk Club, пока в группе остаются активные участники.' using errcode = '22023';
  end if;

  return v_group;
end;
$$;

revoke all on function public.admin_set_group_talk_club(uuid, boolean) from public, anon;
grant execute on function public.admin_set_group_talk_club(uuid, boolean) to authenticated;

create or replace function public.admin_enroll_talk_club_member(
  p_lead_id uuid,
  p_student_id uuid,
  p_group_id uuid,
  p_first_meeting_date date
)
returns public.talk_club_leads
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_lead public.talk_club_leads;
  v_student public.profiles;
  v_group public.groups;
  v_candidate record;
  v_start timestamptz;
  v_end timestamptz;
  v_day_key integer;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  ) then
    raise exception 'Недостаточно прав для распределения заявки.' using errcode = '42501';
  end if;

  select * into v_lead from public.talk_club_leads where id = p_lead_id for update;
  if not found then raise exception 'Заявка Talk Club не найдена.' using errcode = 'P0002'; end if;
  if v_lead.archived then raise exception 'Сначала восстановите заявку из архива.' using errcode = '22023'; end if;
  if v_lead.workflow_status not in ('new', 'working') then
    raise exception 'Эта заявка уже закрыта или зачислена.' using errcode = '22023';
  end if;
  if p_first_meeting_date is null then raise exception 'Укажите дату начала участия.' using errcode = '22023'; end if;
  if p_first_meeting_date < (now() at time zone 'Europe/Moscow')::date then
    raise exception 'Дата начала участия не может быть в прошлом по МСК.' using errcode = '22023';
  end if;

  select * into v_student from public.profiles
  where id = p_student_id and role = 'student' and student_status = 'active'
    and id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid
  for update;
  if not found then raise exception 'Ученик не найден.' using errcode = 'P0002'; end if;

  select g.* into v_group from public.groups g
  where g.id = p_group_id and g.is_talk_club and g.teacher_id is not null
    and exists (select 1 from public.profiles t where t.id = g.teacher_id and t.role = 'teacher')
    and g.teacher_id is distinct from 'd492122c-5d5b-41ad-aae9-e01c044fd77f'::uuid
  for update;
  if not found then raise exception 'Выберите группу, отмеченную как Talk Club.' using errcode = 'P0002'; end if;

  insert into public.talk_club_memberships as membership (group_id, student_id, lead_id, start_date, active)
  values (p_group_id, p_student_id, p_lead_id, p_first_meeting_date, true)
  on conflict (group_id, student_id) do update
    set lead_id = excluded.lead_id,
        start_date = least(membership.start_date, excluded.start_date),
        active = true;

  -- Attach already scheduled future club lessons from the selected start date.
  -- The student retains their own format, main group, and assigned teacher.
  for v_candidate in
    select l.* from public.lessons l
    where l.group_id = p_group_id
      and l.status = 'upcoming'
      and (l.lesson_date at time zone 'Europe/Moscow')::date >= p_first_meeting_date
      and not exists (
        select 1 from public.lessons existing
        where existing.student_id = p_student_id
          and existing.group_id = p_group_id
          and existing.lesson_date = l.lesson_date
      )
    order by l.lesson_date
  loop
    v_start := v_candidate.lesson_date;
    v_end := v_start + make_interval(mins => coalesce(v_candidate.duration_minutes, 60));
    v_day_key := ((v_start at time zone 'Europe/Moscow')::date - date '2000-01-01')::integer;
    perform pg_advisory_xact_lock(hashtext(p_student_id::text), v_day_key);

    if exists (
      select 1 from public.lessons existing
      where existing.student_id = p_student_id
        and existing.status not in ('cancelled', 'rescheduled')
        and existing.lesson_date < v_end
        and existing.lesson_date + make_interval(mins => coalesce(existing.duration_minutes, 60)) > v_start
    ) then
      raise exception 'У ученика есть пересечение с занятием Talk Club %.',
        to_char(v_start at time zone 'Europe/Moscow', 'DD.MM.YYYY HH24:MI') using errcode = '23P01';
    end if;

    insert into public.lessons (
      student_id, teacher_id, lesson_date, topic, duration_minutes, status, is_trial, group_id
    ) values (
      p_student_id, v_candidate.teacher_id, v_candidate.lesson_date, v_candidate.topic,
      v_candidate.duration_minutes, v_candidate.status, false, p_group_id
    );
  end loop;

  update public.talk_club_leads
  set workflow_status = 'assigned', assigned_group_id = p_group_id,
      linked_student_id = p_student_id, first_meeting_date = p_first_meeting_date,
      processed_at = now()
  where id = p_lead_id returning * into v_lead;

  return v_lead;
end;
$$;

revoke all on function public.admin_enroll_talk_club_member(uuid, uuid, uuid, date) from public, anon;
grant execute on function public.admin_enroll_talk_club_member(uuid, uuid, uuid, date) to authenticated;

create or replace function public.admin_schedule_group_lesson(
  p_group_id uuid,
  p_topic text,
  p_lesson_start timestamptz,
  p_duration_minutes integer default 60
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_group public.groups%rowtype;
  v_member_ids uuid[];
  v_members jsonb;
  v_lessons jsonb := '[]'::jsonb;
  v_lesson public.lessons%rowtype;
  v_lock_id uuid;
  v_topic text := btrim(coalesce(p_topic, ''));
  v_start_local timestamp;
  v_end_local timestamp;
  v_school_date date;
  v_day_key integer;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  ) then raise exception 'Only an authenticated admin can schedule group lessons.' using errcode = '42501'; end if;
  if p_group_id is null then raise exception 'Choose a group.' using errcode = '22023'; end if;
  if p_lesson_start is null or p_lesson_start <= now() then
    raise exception 'Group lesson start must be in the future.' using errcode = '22023';
  end if;
  if p_duration_minutes is null or p_duration_minutes < 30 or p_duration_minutes > 180 or p_duration_minutes % 15 <> 0 then
    raise exception 'Duration must be 30–180 minutes in 15-minute increments.' using errcode = '22023';
  end if;
  if v_topic = '' or length(v_topic) > 300 then
    raise exception 'Enter a lesson topic up to 300 characters.' using errcode = '22023';
  end if;

  select * into v_group from public.groups where id = p_group_id for update;
  if not found then raise exception 'Group not found.' using errcode = 'P0002'; end if;
  if v_group.teacher_id is null or not exists (
    select 1 from public.profiles where id = v_group.teacher_id and role = 'teacher'
      and id <> 'd492122c-5d5b-41ad-aae9-e01c044fd77f'::uuid
  ) then raise exception 'Group has no active teacher.' using errcode = '22023'; end if;

  v_start_local := p_lesson_start at time zone 'Europe/Moscow';
  v_end_local := (p_lesson_start + make_interval(mins => p_duration_minutes)) at time zone 'Europe/Moscow';
  if v_start_local::date <> v_end_local::date then
    raise exception 'Group lesson cannot cross the school day boundary.' using errcode = '22023';
  end if;
  v_school_date := v_start_local::date;
  v_day_key := (v_school_date - date '2000-01-01')::integer;

  if v_group.is_talk_club then
    select array_agg(p.id order by p.id),
      coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name) order by p.id), '[]'::jsonb)
    into v_member_ids, v_members
    from public.talk_club_memberships m
    join public.profiles p on p.id = m.student_id
    where m.group_id = p_group_id and m.active and m.start_date <= v_school_date
      and p.role = 'student' and p.student_status = 'active'
      and p.id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid;
  else
    select array_agg(p.id order by p.id),
      coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name) order by p.id), '[]'::jsonb)
    into v_member_ids, v_members
    from public.profiles p
    where p.role = 'student' and p.student_status = 'active' and p.group_id = p_group_id
      and p.id <> '8cf3140a-7922-43db-9cc7-f5b2e99e2262'::uuid;
  end if;
  if coalesce(cardinality(v_member_ids), 0) = 0 then raise exception 'Group has no active students.' using errcode = '22023'; end if;

  for v_lock_id in
    select distinct ids.id from unnest(array_append(v_member_ids, v_group.teacher_id)) as ids(id) order by ids.id
  loop
    perform pg_advisory_xact_lock(hashtext(v_lock_id::text), v_day_key);
  end loop;

  if exists (
    select 1 from public.lessons l
    where l.status not in ('cancelled', 'rescheduled')
      and (l.teacher_id = v_group.teacher_id or l.student_id = any(v_member_ids))
      and l.lesson_date < p_lesson_start + make_interval(mins => p_duration_minutes)
      and l.lesson_date + make_interval(mins => coalesce(l.duration_minutes, 60)) > p_lesson_start
  ) then raise exception 'Teacher or a group member already has a lesson in this time range.' using errcode = '23P01'; end if;

  foreach v_lock_id in array v_member_ids loop
    insert into public.lessons (student_id, teacher_id, lesson_date, topic, duration_minutes, status, is_trial, group_id)
    values (v_lock_id, v_group.teacher_id, p_lesson_start, v_topic, p_duration_minutes, 'upcoming', false, p_group_id)
    returning * into v_lesson;
    v_lessons := v_lessons || jsonb_build_array(to_jsonb(v_lesson));
  end loop;

  return jsonb_build_object('group', to_jsonb(v_group), 'members', v_members,
    'lessons', v_lessons, 'notificationSent', false);
end;
$$;

revoke all on function public.admin_schedule_group_lesson(uuid, text, timestamptz, integer) from public, anon;
grant execute on function public.admin_schedule_group_lesson(uuid, text, timestamptz, integer) to authenticated;
