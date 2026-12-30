-- Private campaign drafts and server-managed delivery records for the admin Notifications page.
-- This migration does not send messages or enable a dispatch endpoint.

create table public.notification_campaigns (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 180),
  body text not null check (length(btrim(body)) between 1 and 10000),
  template_key text,
  audience jsonb not null default '{}'::jsonb check (jsonb_typeof(audience) = 'object'),
  channels text[] not null default array['cabinet']::text[],
  status text not null default 'draft'
    check (status = any (array['draft','queued','sending','sent','partially_failed','failed','cancelled']::text[])),
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (channels <@ array['cabinet','telegram']::text[]),
  check (array_position(channels, null) is null)
);

create index notification_campaigns_created_at_idx
  on public.notification_campaigns (created_at desc);
create index notification_campaigns_status_idx
  on public.notification_campaigns (status, updated_at desc);

create table public.notification_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.notification_campaigns(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete restrict,
  channel text not null check (channel = any (array['cabinet','telegram']::text[])),
  status text not null default 'queued'
    check (status = any (array['queued','sending','sent','delivered','failed','cancelled']::text[])),
  message_snapshot jsonb not null check (jsonb_typeof(message_snapshot) = 'object'),
  provider_message_id text,
  error_code text,
  error_message text,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  queued_at timestamptz not null default now(),
  attempted_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (campaign_id, profile_id, channel)
);

create index notification_campaign_recipients_campaign_idx
  on public.notification_campaign_recipients (campaign_id, channel, status);
create index notification_campaign_recipients_profile_idx
  on public.notification_campaign_recipients (profile_id, queued_at desc);

create table public.notification_delivery_events (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.notification_campaign_recipients(id) on delete cascade,
  event_type text not null
    check (event_type = any (array['queued','attempted','sent','delivered','failed','opened','clicked']::text[])),
  idempotency_key text not null unique,
  provider_message_id text,
  error_code text,
  error_message text,
  occurred_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object')
);

create index notification_delivery_events_recipient_idx
  on public.notification_delivery_events (recipient_id, occurred_at);

alter table public.notification_campaigns enable row level security;
alter table public.notification_campaign_recipients enable row level security;
alter table public.notification_delivery_events enable row level security;

revoke all on public.notification_campaigns from public, anon, authenticated;
revoke all on public.notification_campaign_recipients from public, anon, authenticated;
revoke all on public.notification_delivery_events from public, anon, authenticated;

grant select, delete on public.notification_campaigns to authenticated;
grant insert (title, body, template_key, audience, channels)
  on public.notification_campaigns to authenticated;
grant update (title, body, template_key, audience, channels, updated_at)
  on public.notification_campaigns to authenticated;
grant select on public.notification_campaign_recipients to authenticated;
grant select on public.notification_delivery_events to authenticated;

grant all on public.notification_campaigns to service_role;
grant all on public.notification_campaign_recipients to service_role;
grant all on public.notification_delivery_events to service_role;

create policy "admins read notification campaigns"
  on public.notification_campaigns for select to authenticated
  using (public.is_admin());
create policy "admins create notification drafts"
  on public.notification_campaigns for insert to authenticated
  with check (public.is_admin() and created_by = (select auth.uid()) and status = 'draft');
create policy "admins edit notification drafts"
  on public.notification_campaigns for update to authenticated
  using (public.is_admin() and status = 'draft')
  with check (public.is_admin() and status = 'draft');
create policy "admins delete notification drafts"
  on public.notification_campaigns for delete to authenticated
  using (public.is_admin() and status = 'draft');

create policy "admins read notification campaign recipients"
  on public.notification_campaign_recipients for select to authenticated
  using (public.is_admin());
create policy "admins read notification delivery events"
  on public.notification_delivery_events for select to authenticated
  using (public.is_admin());
