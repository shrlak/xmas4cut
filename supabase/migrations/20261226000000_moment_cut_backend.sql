-- Moment Cut backend schema: rooms, room guests, entitlements, rate limits, RevenueCat event log.
-- All writes go through Edge Functions using the service key + the security-definer RPCs below.
-- Clients (anon / authenticated roles) can only READ their own rooms and entitlements (RLS).

-- ---------------------------------------------------------------------------------------------
-- rooms: duo (같이 찍기) and gallery (손님 폰 갤러리) sessions
-- ---------------------------------------------------------------------------------------------
create table if not exists public.rooms (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('duo', 'gallery')),
  code        text not null check (code ~ '^[0-9]{6}$'),
  peer_id     text not null unique check (peer_id ~ '^mc[0-9a-f]{32}$'),
  host_id     uuid not null references auth.users (id) on delete cascade,
  max_guests  integer check (max_guests is null or max_guests > 0),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  closed_at   timestamptz
);
-- A code is unique among rooms that are not closed (expired rooms are closed lazily by mc_room_open / mc_cleanup).
create unique index if not exists rooms_open_code_key on public.rooms (code) where closed_at is null;
create index if not exists rooms_host_idx on public.rooms (host_id);
create index if not exists rooms_expires_idx on public.rooms (expires_at) where closed_at is null;

create table if not exists public.room_guests (
  room_id    uuid not null references public.rooms (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  joined_at  timestamptz not null default now(),
  primary key (room_id, user_id)
);
create index if not exists room_guests_user_idx on public.room_guests (user_id);

-- ---------------------------------------------------------------------------------------------
-- entitlements: written only by the revenuecat-webhook function
-- ---------------------------------------------------------------------------------------------
create table if not exists public.entitlements (
  user_id      uuid not null references auth.users (id) on delete cascade,
  entitlement  text not null check (length(entitlement) between 1 and 64),
  expires_at   timestamptz,            -- null = no expiry
  product_id   text,
  store        text,
  environment  text,
  updated_at   timestamptz not null default now(),
  primary key (user_id, entitlement)
);

-- ---------------------------------------------------------------------------------------------
-- rate_limits: fixed-window counters (subject = 'u:<user id>' or 'ip:<salted sha256>')
-- ---------------------------------------------------------------------------------------------
create table if not exists public.rate_limits (
  bucket        text not null,
  subject       text not null,
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (bucket, subject, window_start)
);
create index if not exists rate_limits_window_idx on public.rate_limits (window_start);
create index if not exists rate_limits_subject_idx on public.rate_limits (subject);

create table if not exists public.revenuecat_events (
  id           text primary key,
  type         text,
  users        integer,
  received_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------
alter table public.rooms             enable row level security;
alter table public.room_guests       enable row level security;
alter table public.entitlements      enable row level security;
alter table public.rate_limits       enable row level security;
alter table public.revenuecat_events enable row level security;

-- Defence in depth: clients never write any of these tables directly.
revoke all on public.rooms, public.room_guests, public.entitlements, public.rate_limits, public.revenuecat_events from anon, authenticated;
grant select on public.rooms, public.entitlements to authenticated;

drop policy if exists "hosts read own rooms" on public.rooms;
create policy "hosts read own rooms" on public.rooms
  for select to authenticated using ((select auth.uid()) = host_id);

drop policy if exists "users read own entitlements" on public.entitlements;
create policy "users read own entitlements" on public.entitlements
  for select to authenticated using ((select auth.uid()) = user_id);
-- room_guests, rate_limits, revenuecat_events: no policies → no client access at all.

-- ---------------------------------------------------------------------------------------------
-- RPCs (security definer, service_role only)
-- ---------------------------------------------------------------------------------------------

-- One hit on a fixed window; returns whether it is allowed and the seconds until the window resets.
create or replace function public.mc_rate_limit_hit(p_bucket text, p_subject text, p_limit integer, p_window_seconds integer)
returns table (allowed boolean, hits integer, retry_after integer)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  n integer;
begin
  insert into public.rate_limits as r (bucket, subject, window_start, hits)
  values (p_bucket, p_subject, w, 1)
  on conflict (bucket, subject, window_start) do update set hits = r.hits + 1
  returning r.hits into n;
  return query select n <= p_limit, n, greatest(1, ceil(extract(epoch from (w + make_interval(secs => p_window_seconds) - now())))::integer);
end $$;

-- Open a room. Returns the row, or no row when the code is taken by another open room (caller retries).
create or replace function public.mc_room_open(p_host uuid, p_kind text, p_code text, p_peer text, p_ttl_seconds integer, p_max_guests integer)
returns setof public.rooms
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  r public.rooms;
begin
  -- Close expired rooms so their codes can be reused.
  update public.rooms set closed_at = now() where closed_at is null and expires_at < now();
  -- One open room per host per kind.
  update public.rooms set closed_at = now() where closed_at is null and host_id = p_host and kind = p_kind;
  begin
    insert into public.rooms (kind, code, peer_id, host_id, max_guests, expires_at)
      values (p_kind, p_code, p_peer, p_host, p_max_guests, now() + make_interval(secs => p_ttl_seconds))
      returning * into r;
  exception when unique_violation then
    return;   -- code (or, astronomically unlikely, peer id) collision: no row
  end;
  return next r;
end $$;

-- Renew (extend, capped at 24 h after creation) or close a room the caller hosts.
create or replace function public.mc_room_touch(p_host uuid, p_room uuid, p_action text, p_ttl_seconds integer)
returns table (ok boolean, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  r public.rooms;
begin
  if p_action = 'close' then
    update public.rooms set closed_at = now()
      where id = p_room and host_id = p_host and closed_at is null
      returning * into r;
  else
    update public.rooms
      set expires_at = least(created_at + interval '24 hours', now() + make_interval(secs => p_ttl_seconds))
      where id = p_room and host_id = p_host and closed_at is null and expires_at > now()
      returning * into r;
  end if;
  return query select r.id is not null, r.expires_at;
end $$;

-- Resolve a code to the room's peer id for a guest. status: 'ok' | 'not_found' | 'full'
create or replace function public.mc_room_join(p_user uuid, p_code text, p_kind text)
returns table (status text, peer_id text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  r public.rooms;
  n integer;
begin
  select * into r from public.rooms
    where code = p_code and kind = p_kind and closed_at is null and rooms.expires_at > now()
    limit 1;
  if r.id is null then
    return query select 'not_found'::text, null::text, null::timestamptz; return;
  end if;
  if r.host_id <> p_user then
    if r.max_guests is not null and not exists (select 1 from public.room_guests g where g.room_id = r.id and g.user_id = p_user) then
      select count(*) into n from public.room_guests g where g.room_id = r.id;
      if n >= r.max_guests then
        return query select 'full'::text, null::text, null::timestamptz; return;
      end if;
    end if;
    insert into public.room_guests (room_id, user_id) values (r.id, p_user) on conflict do nothing;
  end if;
  return query select 'ok'::text, r.peer_id, r.expires_at;
end $$;

-- Paid entitlement check used when ENFORCE_ENTITLEMENTS = 'true'.
create or replace function public.mc_is_entitled(p_user uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.entitlements e
    where e.user_id = p_user and e.entitlement in ('pro', 'event')
      and (e.expires_at is null or e.expires_at > now())
  );
$$;

-- Housekeeping (run daily with pg_cron, see the optional migration / README).
create or replace function public.mc_cleanup()
returns void
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  update public.rooms set closed_at = now() where closed_at is null and expires_at < now();
  delete from public.rooms where closed_at < now() - interval '1 day';
  delete from public.rate_limits where window_start < now() - interval '1 day';
  delete from public.revenuecat_events where received_at < now() - interval '30 days';
  -- Anonymous users idle for 30 days with no purchase record (Supabase does not delete anonymous users itself).
  delete from auth.users u
    where u.is_anonymous is true
      and coalesce(u.last_sign_in_at, u.created_at) < now() - interval '30 days'
      and not exists (select 1 from public.entitlements e where e.user_id = u.id);
end $$;

revoke all on function public.mc_rate_limit_hit(text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.mc_room_open(uuid, text, text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.mc_room_touch(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.mc_room_join(uuid, text, text) from public, anon, authenticated;
revoke all on function public.mc_is_entitled(uuid) from public, anon, authenticated;
revoke all on function public.mc_cleanup() from public, anon, authenticated;
grant execute on function public.mc_rate_limit_hit(text, text, integer, integer) to service_role;
grant execute on function public.mc_room_open(uuid, text, text, text, integer, integer) to service_role;
grant execute on function public.mc_room_touch(uuid, uuid, text, integer) to service_role;
grant execute on function public.mc_room_join(uuid, text, text) to service_role;
grant execute on function public.mc_is_entitled(uuid) to service_role;
grant execute on function public.mc_cleanup() to service_role;
