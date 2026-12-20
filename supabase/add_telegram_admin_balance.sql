-- LABINCOINS: store Telegram usernames in the public profile so admins can
-- identify request owners and adjust demo balances without exposing UUIDs.

alter table public.demo_profiles
  add column if not exists telegram_username text;

create unique index if not exists demo_profiles_telegram_username_unique
  on public.demo_profiles (lower(telegram_username))
  where telegram_username is not null;

create or replace function public.set_demo_telegram_username(p_username text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_username text := lower(regexp_replace(trim(coalesce(p_username, '')), '^@', ''));
begin
  if v_user is null then
    raise exception 'Потрібно увійти в акаунт.';
  end if;
  if v_username !~ '^[a-z0-9_]{5,32}$' then
    raise exception 'Некоректний Telegram username.';
  end if;

  insert into public.demo_profiles(user_id, telegram_username)
  values (v_user, v_username)
  on conflict (user_id) do update
    set telegram_username = excluded.telegram_username;
exception
  when unique_violation then
    raise exception 'Цей Telegram username вже прив’язаний до іншого акаунта.';
end;
$$;

revoke all on function public.set_demo_telegram_username(text) from public;
grant execute on function public.set_demo_telegram_username(text) to authenticated;
