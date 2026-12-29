-- Host sign-in: the code is traded for a random pass, and wrong guesses are limited
-- to 10 per 10 minutes. A phone that already holds a pass is not affected by the limit.
alter table public.game add column host_fails int not null default 0, add column host_fail_at timestamptz;
create table public.host_passes (pass uuid primary key default gen_random_uuid(), created_at timestamptz not null default now());
alter table public.host_passes enable row level security;
revoke all on public.host_passes from anon, authenticated;

-- In the host_* functions below, p_code is the pass from host_login.
create or replace function public._is_host(p_code text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.host_passes where pass::text = p_code)
$$;

create function public.host_login(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.game; v_pass uuid;
begin
  select * into g from public.game for update;
  if g.host_fails >= 10 and g.host_fail_at > now() - interval '10 minutes' then return '{"error":"too_many"}'; end if;
  if g.host_code_hash is null or extensions.crypt(btrim(coalesce(p_code, '')), g.host_code_hash) <> g.host_code_hash then
    update public.game set host_fail_at = now(),
      host_fails = case when host_fail_at > now() - interval '10 minutes' then host_fails + 1 else 1 end where id;
    return '{"error":"wrong_code"}';
  end if;
  update public.game set host_fails = 0 where id;
  insert into public.host_passes default values returning pass into v_pass;
  return public.host_state(v_pass::text) || jsonb_build_object('pass', v_pass);
end $$;
revoke execute on function public.host_login(text) from public, anon, authenticated;
grant execute on function public.host_login(text) to anon;
