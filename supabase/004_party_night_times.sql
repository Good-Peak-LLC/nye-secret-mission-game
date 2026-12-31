-- Party night: the leaderboard hides at 11:00 PM and scoring ends at 11:30 PM, New York time.
update public.game set hide_at = '2026-12-31 23:00 America/New_York', lock_at = '2026-12-31 23:30 America/New_York' where id;

-- Rejoin codes are gone.
revoke execute on function public.rejoin_game(text, text) from public, anon, authenticated;

create or replace function public._state(p_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', p.name, 'phase', public._phase(), 'now', now(),
    'hide_at', g.hide_at, 'lock_at', g.lock_at,
    'missions', (select coalesce(jsonb_agg(c.mission order by c.mission), '[]') from public.completions c where c.player_id = p.id),
    'board', case when public._phase() in ('open', 'released') then
      (select jsonb_agg(jsonb_build_object('name', b.name, 'score', b.score, 'rank', b.rank, 'me', b.player_id = p.id) order by b.rank)
       from public._board() b) end)
  from public.players p, public.game g where p.id = p_id
$$;

create or replace function public.host_state(p_code text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public._is_host(p_code) then return '{"error":"wrong_code"}'; end if;
  return (select jsonb_build_object('phase', public._phase(), 'now', now(), 'hide_at', hide_at, 'lock_at', lock_at,
    'board', (select coalesce(jsonb_agg(jsonb_build_object('id', b.player_id, 'name', b.name, 'score', b.score, 'rank', b.rank) order by b.rank), '[]') from public._board() b))
    from public.game);
end $$;
