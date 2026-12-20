-- LABINCOINS: user requests for demo-point top-ups.
-- Run once in Supabase SQL Editor after the existing schema.sql has been applied.

create table if not exists public.demo_topup_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount bigint not null check (amount > 0 and amount <= 1000000),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create index if not exists demo_topup_requests_user_created_idx
  on public.demo_topup_requests(user_id, created_at desc);
create index if not exists demo_topup_requests_status_created_idx
  on public.demo_topup_requests(status, created_at desc);

alter table public.demo_topup_requests enable row level security;
drop policy if exists "owner or admin can read topup requests" on public.demo_topup_requests;
create policy "owner or admin can read topup requests"
on public.demo_topup_requests for select to authenticated
using (user_id = (select auth.uid()) or public.is_demo_admin());

revoke insert, update, delete on public.demo_topup_requests from anon, authenticated;
grant select on public.demo_topup_requests to authenticated;

create or replace function public.create_demo_topup_request(p_amount bigint)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then raise exception 'Потрібно увійти в акаунт.'; end if;
  if p_amount is null or p_amount < 1 or p_amount > 1000000 then
    raise exception 'Некоректна кількість демобалів.';
  end if;
  insert into public.demo_topup_requests(user_id, amount)
  values (v_user, p_amount)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.admin_review_demo_topup_request(
  p_request_id uuid,
  p_decision text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.demo_topup_requests%rowtype;
begin
  if not public.is_demo_admin() then raise exception 'Недостатньо прав.'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'Некоректне рішення.'; end if;

  select * into v_request
  from public.demo_topup_requests
  where id = p_request_id
  for update;

  if not found then raise exception 'Заявку не знайдено.'; end if;
  if v_request.status <> 'pending' then raise exception 'Заявку вже оброблено.'; end if;

  if p_decision = 'approved' then
    insert into public.demo_balances(user_id, amount)
    values (v_request.user_id, v_request.amount)
    on conflict (user_id) do update
    set amount = public.demo_balances.amount + excluded.amount,
        updated_at = now();

    insert into public.demo_ledger(user_id, delta, note)
    values (v_request.user_id, v_request.amount, 'Схвалена заявка на додавання демобалів');
  end if;

  update public.demo_topup_requests
  set status = p_decision, reviewed_at = now()
  where id = p_request_id;
end;
$$;

revoke all on function public.create_demo_topup_request(bigint) from public;
revoke all on function public.admin_review_demo_topup_request(uuid,text) from public;
grant execute on function public.create_demo_topup_request(bigint) to authenticated;
grant execute on function public.admin_review_demo_topup_request(uuid,text) to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'demo_topup_requests'
  ) then
    alter publication supabase_realtime add table public.demo_topup_requests;
  end if;
end $$;
