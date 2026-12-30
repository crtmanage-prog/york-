-- Finance foundation for the redesigned admin.
-- Additive only. Review and apply to the isolated test project before production.

alter table public.payments
  add column if not exists payment_url text,
  add column if not exists valid_until date,
  add column if not exists contract_number text,
  add column if not exists contract_date date;

create unique index if not exists payments_contract_number_unique_idx
  on public.payments (contract_number)
  where contract_number is not null and length(btrim(contract_number)) > 0;

create table if not exists public.pricing_settings (
  id smallint primary key default 1 check (id = 1),
  rate_solo integer not null default 600 check (rate_solo >= 0),
  rate_crew integer not null default 500 check (rate_crew >= 0),
  solo_4 integer check (solo_4 >= 0),
  solo_8 integer check (solo_8 >= 0),
  solo_12 integer check (solo_12 >= 0),
  crew_4 integer check (crew_4 >= 0),
  crew_8 integer check (crew_8 >= 0),
  crew_12 integer check (crew_12 >= 0),
  referral_discount_percent numeric(5,2) not null default 0
    check (referral_discount_percent between 0 and 100),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);

-- Existing deployments may already have the package-pricing table without
-- the hourly teacher-rate columns. CREATE TABLE IF NOT EXISTS does not evolve
-- an existing table, so add these columns explicitly and preserve any values
-- if the migration is re-run.
alter table public.pricing_settings
  add column if not exists rate_solo integer not null default 600 check (rate_solo >= 0),
  add column if not exists rate_crew integer not null default 500 check (rate_crew >= 0),
  add column if not exists updated_by uuid references public.profiles(id) on delete set null;

insert into public.pricing_settings (id, rate_solo, rate_crew)
values (1, 600, 500)
on conflict (id) do nothing;

create table if not exists public.payment_link_settings (
  id smallint primary key default 1 check (id = 1),
  solo_full_url text,
  updated_at timestamptz not null default now()
);

insert into public.payment_link_settings (id)
values (1)
on conflict (id) do nothing;

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  category text not null check (length(btrim(category)) > 0),
  amount numeric(12,2) not null check (amount > 0),
  expense_date date not null,
  description text,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null
);

-- The production project can already have an expenses table from the legacy
-- finance page. Add the ownership column explicitly because CREATE TABLE IF
-- NOT EXISTS does not modify that existing table.
alter table public.expenses
  add column if not exists created_by uuid references public.profiles(id) on delete set null;

create index if not exists expenses_date_idx
  on public.expenses (expense_date desc, created_at desc);

create table if not exists public.payment_contracts (
  payment_id uuid primary key references public.payments(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null,
  content_type text not null check (content_type in (
    'application/pdf', 'image/png', 'image/jpeg', 'image/webp'
  )),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  created_at timestamptz not null default now(),
  uploaded_by uuid references public.profiles(id) on delete set null,
  check (storage_path like payment_id::text || '/%')
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'york-payment-contracts',
  'york-payment-contracts',
  false,
  10485760,
  array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

alter table public.pricing_settings enable row level security;
drop policy if exists pricing_settings_admin_all on public.pricing_settings;
create policy pricing_settings_admin_all on public.pricing_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
grant select, insert, update, delete on public.pricing_settings to authenticated;

alter table public.payment_link_settings enable row level security;
drop policy if exists payment_link_settings_admin_all on public.payment_link_settings;
create policy payment_link_settings_admin_all on public.payment_link_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
grant select, insert, update, delete on public.payment_link_settings to authenticated;

alter table public.expenses enable row level security;
drop policy if exists expenses_admin_all on public.expenses;
create policy expenses_admin_all on public.expenses
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
grant select, insert, update, delete on public.expenses to authenticated;

alter table public.payment_contracts enable row level security;
drop policy if exists payment_contracts_admin_all on public.payment_contracts;
create policy payment_contracts_admin_all on public.payment_contracts
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
grant select, insert, update, delete on public.payment_contracts to authenticated;

drop policy if exists york_payment_contracts_admin_select on storage.objects;
create policy york_payment_contracts_admin_select on storage.objects
  for select to authenticated
  using (bucket_id = 'york-payment-contracts' and public.is_admin());

drop policy if exists york_payment_contracts_admin_insert on storage.objects;
create policy york_payment_contracts_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'york-payment-contracts' and public.is_admin());

drop policy if exists york_payment_contracts_admin_update on storage.objects;
create policy york_payment_contracts_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'york-payment-contracts' and public.is_admin())
  with check (bucket_id = 'york-payment-contracts' and public.is_admin());

drop policy if exists york_payment_contracts_admin_delete on storage.objects;
create policy york_payment_contracts_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'york-payment-contracts' and public.is_admin());
