-- Contract copies retain the number of the source while issued numbers stay unique.
alter table public.payments
  add column contract_source_payment_id uuid,
  add column contract_starts_on date,
  add constraint payments_contract_source_owner_fkey
    foreign key (contract_source_payment_id, student_id)
    references public.payments (id, student_id),
  add constraint payments_contract_source_not_self
    check (contract_source_payment_id is null or contract_source_payment_id <> id);

create unique index payments_issued_contract_number_unique_idx
  on public.payments (contract_number)
  where contract_source_payment_id is null
    and contract_number is not null and length(btrim(contract_number)) > 0;
drop index public.payments_contract_number_unique_idx;

alter table public.payment_contracts add column representative_full_name text;

-- Pricing has a public read policy on legacy installations. Keep payment details separate.
create table public.contract_issuer_settings (
  id smallint primary key check (id = 1),
  payment_phone text check (payment_phone is null or payment_phone ~ '^\+7[0-9]{10}$')
);

alter table public.contract_issuer_settings enable row level security;
revoke all on table public.contract_issuer_settings from public, anon, authenticated, service_role;
grant select on table public.contract_issuer_settings to authenticated;

create policy contract_issuer_admin_read on public.contract_issuer_settings
  for select to authenticated
  using ((select public.is_admin()));

insert into public.contract_issuer_settings (id) values (1);

create or replace function public.admin_resolve_contract_student(p_operation uuid, p_student jsonb)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  account_id uuid;
  student_role text;
  internal_email text := 'stucontract' || replace(p_operation::text, '-', '') || '@weyork.internal';
begin
  if not public.is_admin() then
    raise exception 'Действие доступно администратору.' using errcode = '42501';
  end if;
  select u.id into account_id from auth.users u where u.email = internal_email;
  if account_id is null then return null; end if;
  select p.role into student_role from public.profiles p where p.id = account_id;
  if student_role is null then
    if nullif(btrim(p_student->>'full_name'), '') is null then
      raise exception 'Укажите ФИО ученика.' using errcode = '22023';
    end if;
    -- The Auth account already exists. Repair a profile if provisioning stopped between these writes.
    insert into public.profiles (id, full_name, role, format, contact_telegram, contact_phone)
    values (account_id, btrim(p_student->>'full_name'), 'student',
      case when p_student->>'format' = 'CREW' then 'CREW' else 'SOLO' end,
      nullif(btrim(p_student->>'contact_telegram'), ''), nullif(btrim(p_student->>'contact_phone'), ''))
    on conflict (id) do nothing;
    select p.role into student_role from public.profiles p where p.id = account_id;
  end if;
  if student_role is distinct from 'student' then
    raise exception 'Учётная запись для договора не является профилем ученика.' using errcode = '22023';
  end if;
  return account_id;
end;
$$;

revoke all on function public.admin_resolve_contract_student(uuid, jsonb) from public, anon;
grant execute on function public.admin_resolve_contract_student(uuid, jsonb) to authenticated;

create or replace function public.admin_save_payment_contract(
  p_payment jsonb, p_student jsonb, p_file jsonb, p_source uuid
) returns uuid
language plpgsql
security invoker
set search_path = public, storage, pg_catalog
as $$
declare
  target_payment_id uuid := (p_payment->>'id')::uuid;
  target_student_id uuid := (p_payment->>'student_id')::uuid;
  package_format text := p_payment->>'package_format';
  contract_number text := btrim(p_payment->>'contract_number');
  contract_date date := (p_payment->>'contract_date')::date;
  starts_on date := (p_payment->>'contract_starts_on')::date;
  package_status text := p_payment->>'status';
  lesson_count integer := (p_payment->>'lessons_included')::integer;
  package_amount numeric := (p_payment->>'amount')::numeric;
  file_path text := p_file->>'path';
  representative_name text := nullif(btrim(p_file->>'representative_full_name'), '');
  source_payment public.payments%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Действие доступно администратору.' using errcode = '42501';
  end if;
  if p_student is not null then
    raise exception 'Сначала создайте учётную запись ученика.' using errcode = '22023';
  end if;
  if target_payment_id is null or target_student_id is null or starts_on is null
    or coalesce(package_format, '') not in ('SOLO', 'CREW', 'TALK_CLUB')
    or coalesce(package_status, '') not in ('pending', 'active')
    or coalesce(lesson_count, 0) < 1 or package_amount is null or package_amount < 0
    or package_amount <> trunc(package_amount) then
    raise exception 'Проверьте данные абонемента.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(target_payment_id::text, 1));
  if exists (select 1 from public.payments p where p.id = target_payment_id) then
    if exists (
      select 1 from public.payment_contracts c
      where c.payment_id = target_payment_id and c.student_id = target_student_id
    ) then
      return target_payment_id;
    end if;
    raise exception 'Найден конфликт сохранения абонемента.' using errcode = '23505';
  end if;
  if file_path is null or file_path not like target_payment_id::text || '/%'
    or not exists (
      select 1 from storage.objects obj
      where obj.bucket_id = 'york-payment-contracts' and obj.name = file_path
        and obj.metadata->>'mimetype' = p_file->>'content_type'
        and (obj.metadata->>'size')::bigint = (p_file->>'size_bytes')::bigint
    ) then
    raise exception 'Загруженный файл договора не найден.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(target_student_id::text, 0));
  if not exists (select 1 from public.profiles p where p.id = target_student_id and p.role = 'student') then
    raise exception 'Профиль ученика не найден.' using errcode = '22023';
  end if;
  if exists (select 1 from public.payments p where p.student_id = target_student_id and p.status = 'pending') then
    raise exception 'У ученика уже есть неоплаченный абонемент.' using errcode = '22023';
  end if;
  if p_source is not null then
    select p.* into source_payment from public.payments p
      join public.payment_contracts c on c.payment_id = p.id and c.student_id = p.student_id
      where p.id = p_source and p.student_id = target_student_id;
    if not found or source_payment.contract_number is null then
      raise exception 'Договор ученика для продления не найден.' using errcode = '22023';
    end if;
    contract_number := source_payment.contract_number;
    contract_date := source_payment.contract_date;
    select c.representative_full_name into representative_name
      from public.payment_contracts c where c.payment_id = p_source;
  elsif contract_date is null or coalesce(contract_number, '') !~ '^[0-9]{4}-[0-9]{3,}$'
    or left(contract_number, 4) <> to_char(contract_date, 'YYYY') then
    raise exception 'Проверьте номер и дату договора.' using errcode = '22023';
  end if;
  insert into public.payments (
    id, student_id, package_format, status, lessons_included, lessons_used, amount, paid_at,
    contract_number, contract_date, contract_source_payment_id, contract_starts_on
  ) values (
    target_payment_id, target_student_id, package_format, package_status, lesson_count, 0, package_amount,
    case when package_status = 'active' then (now() at time zone 'Europe/Moscow')::date end,
    contract_number, contract_date, p_source, starts_on
  );
  insert into public.payment_contracts (
    payment_id, student_id, storage_path, file_name, content_type, size_bytes, uploaded_by, representative_full_name
  ) values (
    target_payment_id, target_student_id, file_path, p_file->>'file_name', p_file->>'content_type',
    (p_file->>'size_bytes')::bigint, auth.uid(), representative_name
  );
  return target_payment_id;
end;
$$;

revoke all on function public.admin_save_payment_contract(jsonb, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.admin_save_payment_contract(jsonb, jsonb, jsonb, uuid) to authenticated;
