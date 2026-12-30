-- The final list has 53 missions.
create or replace function public.set_mission(p_token uuid, p_mission int, p_done boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from public.players where token = p_token;
  if v_id is null then return '{"error":"unknown_player"}'; end if;
  if p_mission is null or p_mission not between 1 and 53 then return '{"error":"bad_mission"}'; end if;
  if public._phase() in ('locked', 'released') then return '{"error":"closed"}'; end if;
  if p_done then insert into public.completions (player_id, mission) values (v_id, p_mission) on conflict do nothing;
  else delete from public.completions where player_id = v_id and mission = p_mission; end if;
  return public._state(v_id);
end $$;
