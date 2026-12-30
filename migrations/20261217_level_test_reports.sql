-- Level-test reports and legacy summaries.
-- Additive migration. Apply to the isolated test project first, then review
-- separately before any production rollout.

create table if not exists public.level_test_reports (
  id uuid primary key default gen_random_uuid(),
  public_code text not null unique check (public_code ~ '^[A-Za-z0-9]{12}$'),
  student_id uuid references public.profiles(id) on delete set null,
  format text not null check (format in ('express', 'balance', 'deep')),
  overall numeric not null check (overall between 1 and 5),
  level text not null check (level in ('A1', 'A2', 'B1', 'B2', 'C1')),
  skills jsonb not null default '{}'::jsonb,
  archetype text,
  axes jsonb,
  answers jsonb not null default '{}'::jsonb,
  duration_sec integer not null default 0 check (duration_sec between 0 and 86399),
  telegram_consent_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.level_test_reports add column if not exists telegram_consent_at timestamptz;

create index if not exists level_test_reports_student_created_idx
  on public.level_test_reports (student_id, created_at desc)
  where student_id is not null;

alter table public.level_test_reports enable row level security;
revoke all on public.level_test_reports from anon, authenticated;
grant insert (public_code, format, overall, level, skills, archetype, axes, answers, duration_sec, student_id)
  on public.level_test_reports to anon, authenticated;
grant select on public.level_test_reports to authenticated;

drop policy if exists level_test_reports_public_submit on public.level_test_reports;
create policy level_test_reports_public_submit on public.level_test_reports
  for insert to anon, authenticated
  with check (
    student_id is null
    or student_id = (select auth.uid())
  );

drop policy if exists level_test_reports_student_read on public.level_test_reports;
create policy level_test_reports_student_read on public.level_test_reports
  for select to authenticated
  using (student_id = (select auth.uid()));

drop policy if exists level_test_reports_admin_all on public.level_test_reports;
create policy level_test_reports_admin_all on public.level_test_reports
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create table if not exists public.level_test_results (
  id uuid primary key default gen_random_uuid(),
  student_id uuid references public.profiles(id) on delete set null,
  test_type text not null check (test_type in ('express', 'full')),
  score integer not null check (score >= 0),
  max_score integer not null check (max_score > 0 and score <= max_score),
  level text not null check (level in ('A1', 'A2', 'B1', 'B2', 'C1')),
  level_name text,
  contacted boolean not null default false,
  archived boolean not null default false,
  skills jsonb not null default '{}'::jsonb,
  duration_sec integer check (duration_sec is null or duration_sec between 0 and 86399),
  created_at timestamptz not null default now()
);

create index if not exists level_test_results_student_created_idx
  on public.level_test_results (student_id, created_at desc)
  where student_id is not null;

alter table public.level_test_results enable row level security;
revoke all on public.level_test_results from anon, authenticated;
grant insert (student_id, test_type, score, max_score, level, level_name, skills, duration_sec)
  on public.level_test_results to anon, authenticated;
grant select on public.level_test_results to authenticated;
grant update (contacted, archived) on public.level_test_results to authenticated;

drop policy if exists level_test_results_public_submit on public.level_test_results;
create policy level_test_results_public_submit on public.level_test_results
  for insert to anon, authenticated
  with check (
    student_id is null
    or student_id = (select auth.uid())
  );

drop policy if exists level_test_results_student_read on public.level_test_results;
create policy level_test_results_student_read on public.level_test_results
  for select to authenticated
  using (student_id = (select auth.uid()));

drop policy if exists level_test_results_admin_all on public.level_test_results;
create policy level_test_results_admin_all on public.level_test_results
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

alter table public.trial_requests
  add column if not exists level_report_code text,
  add column if not exists level_report_id uuid references public.level_test_reports(id) on delete set null;

create index if not exists trial_requests_level_report_id_idx
  on public.trial_requests (level_report_id)
  where level_report_id is not null;

create or replace function public.link_trial_request_level_report()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.level_report_code is null or new.level_report_code = '' then
    new.level_report_id := null;
    return new;
  end if;

  select r.id into new.level_report_id
  from public.level_test_reports r
  where r.public_code = new.level_report_code;

  return new;
end;
$$;

revoke all on function public.link_trial_request_level_report() from public, anon, authenticated;

drop trigger if exists trial_requests_link_level_report on public.trial_requests;
create trigger trial_requests_link_level_report
  before insert or update of level_report_code on public.trial_requests
  for each row execute function public.link_trial_request_level_report();

-- Keep the deployed function and its return type when upgrading an existing project.
do $install$
begin
  if to_regprocedure('public.admin_link_level_report(uuid,uuid)') is null then
    execute $definition$
create or replace function public.admin_link_level_report(p_report_id uuid, p_student_id uuid)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = p_student_id and p.role = 'student'
  ) then
    raise exception 'Student profile not found' using errcode = '22023';
  end if;

  update public.level_test_reports
    set student_id = p_student_id
    where id = p_report_id;

  if not found then
    raise exception 'Level-test report not found' using errcode = '22023';
  end if;

  return p_report_id;
end;
$$;
    $definition$;
  end if;
end;
$install$;

revoke all on function public.admin_link_level_report(uuid, uuid) from public, anon;
grant execute on function public.admin_link_level_report(uuid, uuid) to authenticated;

-- Keep the deployed function and its return type when upgrading an existing project.
do $install$
begin
  if to_regprocedure('public.get_public_level_report(text)') is null then
    execute $definition$
create or replace function public.get_public_level_report(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'id', r.id,
    'public_code', r.public_code,
    'format', r.format,
    'overall', r.overall,
    'level', r.level,
    'skills', r.skills,
    'archetype', r.archetype,
    'axes', r.axes,
    'created_at', r.created_at
  )
  from public.level_test_reports r
  where r.public_code = p_code
    and p_code ~ '^[A-Za-z0-9]{12}$'
$$;
    $definition$;
  end if;
end;
$install$;

revoke all on function public.get_public_level_report(text) from public;
grant execute on function public.get_public_level_report(text) to anon, authenticated;

create table if not exists public.level_test_report_events (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.level_test_reports(id) on delete cascade,
  event_type text not null check (event_type in ('share', 'result_view')),
  created_at timestamptz not null default now()
);

alter table public.level_test_report_events enable row level security;
revoke all on public.level_test_report_events from anon, authenticated;
grant select on public.level_test_report_events to authenticated;

drop policy if exists level_test_report_events_admin_read on public.level_test_report_events;
create policy level_test_report_events_admin_read on public.level_test_report_events
  for select to authenticated using (public.is_admin());

-- Keep the deployed function and its return type when upgrading an existing project.
do $install$
begin
  if to_regprocedure('public.record_level_report_event(text,text)') is null then
    execute $definition$
create or replace function public.record_level_report_event(p_code text, p_event text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_report_id uuid;
begin
  if p_event not in ('share', 'result_view') then
    raise exception 'Unsupported level-report event' using errcode = '22023';
  end if;

  select r.id into v_report_id
  from public.level_test_reports r
  where r.public_code = p_code;

  if v_report_id is not null then
    insert into public.level_test_report_events (report_id, event_type)
    values (v_report_id, p_event);
  end if;
end;
$$;
    $definition$;
  end if;
end;
$install$;

revoke all on function public.record_level_report_event(text, text) from public;
grant execute on function public.record_level_report_event(text, text) to anon, authenticated;

-- Keep the deployed function and its return type when upgrading an existing project.
do $install$
begin
  if to_regprocedure('public.record_level_report_consent(text)') is null then
    execute $definition$
create or replace function public.record_level_report_consent(p_code text)
returns void
language sql
security definer
set search_path = pg_catalog, public
as $$
  update public.level_test_reports
  set telegram_consent_at = coalesce(telegram_consent_at, now())
  where public_code = p_code
$$;
    $definition$;
  end if;
end;
$install$;

revoke all on function public.record_level_report_consent(text) from public;
grant execute on function public.record_level_report_consent(text) to anon, authenticated;
