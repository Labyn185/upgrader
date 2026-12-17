-- LABINCOINS: demo points only. No money, cash-out, skins or item transfers.
create extension if not exists pgcrypto;

create table if not exists public.demo_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create table if not exists public.demo_balances (
  user_id uuid primary key references auth.users(id) on delete cascade,
  amount bigint not null default 0 check (amount >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.demo_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  delta bigint not null check (delta <> 0),
  note text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.demo_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount bigint not null check (amount > 0 and amount <= 1000000),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create index if not exists demo_requests_user_created_idx on public.demo_requests(user_id, created_at desc);
create index if not exists demo_requests_status_created_idx on public.demo_requests(status, created_at desc);
create index if not exists demo_ledger_user_created_idx on public.demo_ledger(user_id, created_at desc);

create or replace function public.demo_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.demo_profiles(user_id) values (new.id) on conflict do nothing;
  insert into public.demo_balances(user_id, amount) values (new.id, 0) on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists demo_auth_user_created on auth.users;
create trigger demo_auth_user_created
after insert on auth.users
for each row execute procedure public.demo_handle_new_user();

-- Admin status is stored in Supabase app_metadata, which users cannot edit themselves.
create or replace function public.is_demo_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role' = 'admin', false);
$$;

alter table public.demo_profiles enable row level security;
alter table public.demo_balances enable row level security;
alter table public.demo_ledger enable row level security;
alter table public.demo_requests enable row level security;

drop policy if exists "profile owner or admin can read" on public.demo_profiles;
create policy "profile owner or admin can read" on public.demo_profiles
for select to authenticated
using (user_id = (select auth.uid()) or public.is_demo_admin());

drop policy if exists "profile owner can update own display name" on public.demo_profiles;
create policy "profile owner can update own display name" on public.demo_profiles
for update to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

drop policy if exists "owner or admin can read balances" on public.demo_balances;
create policy "owner or admin can read balances" on public.demo_balances
for select to authenticated
using (user_id = (select auth.uid()) or public.is_demo_admin());

drop policy if exists "owner or admin can read ledger" on public.demo_ledger;
create policy "owner or admin can read ledger" on public.demo_ledger
for select to authenticated
using (user_id = (select auth.uid()) or public.is_demo_admin());

drop policy if exists "owner or admin can read requests" on public.demo_requests;
create policy "owner or admin can read requests" on public.demo_requests
for select to authenticated
using (user_id = (select auth.uid()) or public.is_demo_admin());

-- No direct client writes to balances, ledger, or requests.
revoke insert, update, delete on public.demo_balances from anon, authenticated;
revoke insert, update, delete on public.demo_ledger from anon, authenticated;
revoke insert, update, delete on public.demo_requests from anon, authenticated;
grant select on public.demo_profiles, public.demo_balances, public.demo_ledger, public.demo_requests to authenticated;
grant update (display_name) on public.demo_profiles to authenticated;

create or replace function public.create_demo_request(p_amount bigint)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_balance bigint;
  v_reserved bigint;
  v_id uuid;
begin
  if v_user is null then raise exception 'Потрібно увійти в акаунт.'; end if;
  if p_amount is null or p_amount < 1 or p_amount > 1000000 then
    raise exception 'Некоректна кількість демобалів.';
  end if;

  select amount into v_balance
  from public.demo_balances
  where user_id = v_user
  for update;

  if not found then raise exception 'Баланс акаунта не знайдено.'; end if;

  select coalesce(sum(amount), 0) into v_reserved
  from public.demo_requests
  where user_id = v_user and status = 'pending';

  if v_balance - v_reserved < p_amount then
    raise exception 'Недостатньо доступних демобалів.';
  end if;

  insert into public.demo_requests(user_id, amount)
  values (v_user, p_amount)
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.admin_adjust_demo_balance(
  p_user_id uuid,
  p_delta bigint,
  p_note text default ''
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance bigint;
begin
  if not public.is_demo_admin() then raise exception 'Недостатньо прав.'; end if;
  if p_user_id is null or p_delta is null or p_delta = 0 or abs(p_delta) > 1000000 then
    raise exception 'Некоректна операція.';
  end if;

  select amount into v_balance
  from public.demo_balances
  where user_id = p_user_id
  for update;

  if not found then raise exception 'Акаунт не знайдено.'; end if;
  if v_balance + p_delta < 0 then raise exception 'Баланс не може бути від’ємним.'; end if;

  update public.demo_balances
  set amount = amount + p_delta, updated_at = now()
  where user_id = p_user_id;

  insert into public.demo_ledger(user_id, delta, note)
  values (p_user_id, p_delta, left(coalesce(p_note, ''), 120));
end;
$$;

create or replace function public.admin_review_demo_request(
  p_request_id uuid,
  p_decision text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.demo_requests%rowtype;
  v_balance bigint;
begin
  if not public.is_demo_admin() then raise exception 'Недостатньо прав.'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'Некоректне рішення.'; end if;

  select * into v_request
  from public.demo_requests
  where id = p_request_id
  for update;

  if not found then raise exception 'Заявку не знайдено.'; end if;
  if v_request.status <> 'pending' then raise exception 'Заявку вже оброблено.'; end if;

  if p_decision = 'approved' then
    select amount into v_balance
    from public.demo_balances
    where user_id = v_request.user_id
    for update;

    if not found or v_balance < v_request.amount then
      raise exception 'Недостатньо балів для схвалення. Перевір баланс.';
    end if;

    update public.demo_balances
    set amount = amount - v_request.amount, updated_at = now()
    where user_id = v_request.user_id;

    insert into public.demo_ledger(user_id, delta, note)
    values (v_request.user_id, -v_request.amount, 'Схвалена демо-заявка на списання');
  end if;

  update public.demo_requests
  set status = p_decision, reviewed_at = now()
  where id = p_request_id;
end;
$$;

revoke all on function public.create_demo_request(bigint) from public;
revoke all on function public.admin_adjust_demo_balance(uuid,bigint,text) from public;
revoke all on function public.admin_review_demo_request(uuid,text) from public;
grant execute on function public.create_demo_request(bigint) to authenticated;
grant execute on function public.admin_adjust_demo_balance(uuid,bigint,text) to authenticated;
grant execute on function public.admin_review_demo_request(uuid,text) to authenticated;

-- Enable Supabase Realtime notifications for new requests (safe to run repeatedly).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'demo_requests'
  ) then
    alter publication supabase_realtime add table public.demo_requests;
  end if;
end $$;
