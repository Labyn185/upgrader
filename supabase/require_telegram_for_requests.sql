-- LABINCOINS: every demo request must belong to a profile with a saved Telegram username.
-- Run this migration in Supabase SQL Editor after the Telegram profile migration.

create or replace function public.require_demo_telegram_for_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1
    from public.demo_profiles p
    where p.user_id = new.user_id
      and nullif(trim(p.telegram_username), '') is not null
  ) then
    raise exception 'Спочатку вкажи та збережи Telegram username у своєму профілі.';
  end if;

  return new;
end;
$$;

drop trigger if exists demo_requests_require_telegram
  on public.demo_requests;

create trigger demo_requests_require_telegram
before insert or update of user_id on public.demo_requests
for each row
execute function public.require_demo_telegram_for_request();

drop trigger if exists demo_topup_requests_require_telegram
  on public.demo_topup_requests;

create trigger demo_topup_requests_require_telegram
before insert or update of user_id on public.demo_topup_requests
for each row
execute function public.require_demo_telegram_for_request();

revoke all on function public.require_demo_telegram_for_request() from public;
grant execute on function public.require_demo_telegram_for_request() to authenticated;
