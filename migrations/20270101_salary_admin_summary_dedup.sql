-- Run after confirmed lesson accounting. One admin summary per kind and month.
create table if not exists public.salary_admin_summary_log (
  kind text not null check (kind in ('salary_reminder', 'salary')),
  period_key text not null,
  created_at timestamptz not null default now(),
  primary key (kind, period_key)
);
alter table public.salary_admin_summary_log enable row level security;
revoke all on public.salary_admin_summary_log from public, anon, authenticated;

do $patch$
declare
  sender record;
  fn regprocedure;
  source text;
  guard constant text := 'if admin_summary <> '''' then';
  replacement text;
begin
  for sender in
    select * from (values
      ('send_salary_day_before_reminder', 'salary_reminder'),
      ('send_teacher_salary_notifications', 'salary')
    ) as senders(name, kind)
  loop
    fn := to_regprocedure('public.' || sender.name || '()');
    if fn is null then
      if exists (select from pg_proc where pronamespace = 'public'::regnamespace and proname = sender.name) then
        raise exception 'Inspect salary sender signature: %', sender.name;
      end if;
      continue;
    end if;

    source := pg_get_functiondef(fn);
    if strpos(source, 'public.salary_admin_summary_log') > 0 then
      continue;
    end if;
    if strpos(source, 'public.york_paid_sessions l') = 0
       or (length(source) - length(replace(source, guard, ''))) <> length(guard) then
      raise exception 'Inspect salary sender before adding admin summary deduplication: %', sender.name;
    end if;

    replacement := format(
      '%s
    insert into public.salary_admin_summary_log (kind, period_key)
    values (%L, period_key) on conflict do nothing;
    if not found then
      return;
    end if;',
      guard, sender.kind
    );
    execute replace(source, guard, replacement);
  end loop;
end;
$patch$;
