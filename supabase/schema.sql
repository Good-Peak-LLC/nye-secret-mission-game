-- Secret Mission: NYE. Guests can only reach the data through the functions below.
create table public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_key text not null unique,
  token uuid not null unique,
  pin text not null,
  pin_fails int not null default 0,
  pin_fail_at timestamptz,
  joined_at timestamptz not null default now()
);
create table public.completions (
  player_id uuid not null references public.players(id) on delete cascade,
  mission int not null check (mission between 1 and 60),
  completed_at timestamptz not null default clock_timestamp(),
  primary key (player_id, mission)
);
create table public.game (
  id boolean primary key default true check (id),
  hide_at timestamptz not null,
  lock_at timestamptz not null,
  released boolean not null default false,
  host_code_hash text
);
alter table public.players enable row level security;
alter table public.completions enable row level security;
alter table public.game enable row level security;
revoke all on public.players, public.completions, public.game from anon, authenticated;

insert into public.game (hide_at, lock_at)
values ('2026-12-31 23:30 America/New_York', '2027-01-01 00:00 America/New_York');

create function public._phase() returns text language sql stable security definer set search_path = '' as $$
  select case when released and now() >= lock_at then 'released' when now() >= lock_at then 'locked'
              when now() >= hide_at then 'hidden' else 'open' end from public.game
$$;

-- Tie-break: whoever reached their score first ranks higher.
create function public._board() returns table (player_id uuid, name text, pin text, score int, rank int)
language sql stable security definer set search_path = '' as $$
  select p.id, p.name, p.pin, count(c.mission)::int,
    (row_number() over (order by count(c.mission) desc, max(c.completed_at) asc nulls last, p.joined_at, p.id))::int
  from public.players p left join public.completions c on c.player_id = p.id
  group by p.id
$$;

create function public._state(p_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', p.name, 'pin', p.pin, 'phase', public._phase(), 'now', now(),
    'hide_at', g.hide_at, 'lock_at', g.lock_at,
    'missions', (select coalesce(jsonb_agg(c.mission order by c.mission), '[]') from public.completions c where c.player_id = p.id),
    'board', case when public._phase() in ('open', 'released') then
      (select jsonb_agg(jsonb_build_object('name', b.name, 'score', b.score, 'rank', b.rank, 'me', b.player_id = p.id) order by b.rank)
       from public._board() b) end)
  from public.players p, public.game g where p.id = p_id
$$;

create function public.get_state(p_token uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select public._state(id) from public.players where token = p_token), '{"error":"unknown_player"}')
$$;

-- The phone makes the token, so a retry after a dropped connection finds the same player.
create function public.join_game(p_name text, p_token uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_name text := btrim(regexp_replace(p_name, '\s+', ' ', 'g')); v_id uuid;
begin
  select id into v_id from public.players where token = p_token;
  if v_id is not null then return public._state(v_id); end if;
  if v_name is null or char_length(v_name) not between 1 and 20 or p_token is null then return '{"error":"bad_name"}'; end if;
  if (select count(*) from public.players) >= 200 then return '{"error":"full"}'; end if;
  insert into public.players (name, name_key, token, pin)
  values (v_name, lower(v_name), p_token, lpad(floor(random() * 10000)::int::text, 4, '0'))
  on conflict do nothing returning id into v_id;
  if v_id is null then return '{"error":"name_taken"}'; end if;
  return public._state(v_id);
end $$;

create function public.rejoin_game(p_name text, p_pin text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.players;
begin
  select * into v from public.players where name_key = lower(btrim(regexp_replace(p_name, '\s+', ' ', 'g'))) for update;
  if v.id is null then return '{"error":"wrong_pin"}'; end if;
  if v.pin_fails >= 8 and v.pin_fail_at > now() - interval '2 minutes' then return '{"error":"too_many"}'; end if;
  if v.pin is distinct from btrim(p_pin) then
    update public.players set pin_fails = case when pin_fails >= 8 then 1 else pin_fails + 1 end, pin_fail_at = now() where id = v.id;
    return '{"error":"wrong_pin"}';
  end if;
  update public.players set pin_fails = 0 where id = v.id;
  return public._state(v.id) || jsonb_build_object('token', v.token);
end $$;

create function public.set_mission(p_token uuid, p_mission int, p_done boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from public.players where token = p_token;
  if v_id is null then return '{"error":"unknown_player"}'; end if;
  if p_mission is null or p_mission not between 1 and 60 then return '{"error":"bad_mission"}'; end if;
  if public._phase() in ('locked', 'released') then return '{"error":"closed"}'; end if;
  if p_done then insert into public.completions (player_id, mission) values (v_id, p_mission) on conflict do nothing;
  else delete from public.completions where player_id = v_id and mission = p_mission; end if;
  return public._state(v_id);
end $$;

create function public._is_host(p_code text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select host_code_hash = encode(extensions.digest(upper(btrim(p_code)), 'sha256'), 'hex') from public.game), false)
$$;

create function public.host_state(p_code text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public._is_host(p_code) then return '{"error":"wrong_code"}'; end if;
  return (select jsonb_build_object('phase', public._phase(), 'now', now(), 'hide_at', hide_at, 'lock_at', lock_at,
    'board', (select coalesce(jsonb_agg(jsonb_build_object('id', b.player_id, 'name', b.name, 'pin', b.pin, 'score', b.score, 'rank', b.rank) order by b.rank), '[]') from public._board() b))
    from public.game);
end $$;

create function public.host_release(p_code text, p_released boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public._is_host(p_code) then return '{"error":"wrong_code"}'; end if;
  if p_released and public._phase() in ('open', 'hidden') then return '{"error":"too_early"}'; end if;
  update public.game set released = coalesce(p_released, false) where id;
  return public.host_state(p_code);
end $$;

create function public.host_remove(p_code text, p_player uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public._is_host(p_code) then return '{"error":"wrong_code"}'; end if;
  delete from public.players where id = p_player;
  return public.host_state(p_code);
end $$;

create function public.host_reset(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public._is_host(p_code) then return '{"error":"wrong_code"}'; end if;
  delete from public.players where true;
  update public.game set released = false where id;
  return public.host_state(p_code);
end $$;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.get_state(uuid), public.join_game(text, uuid), public.rejoin_game(text, text),
  public.set_mission(uuid, int, boolean), public.host_state(text), public.host_release(text, boolean),
  public.host_remove(text, uuid), public.host_reset(text) to anon;
