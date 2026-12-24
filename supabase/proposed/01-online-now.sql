-- PROPOSED, NOT APPLIED to the live service (needs John's yes). Stands alone; the extension works with or without it.
-- What the setup screen and the queue can say about right now: how many other people are waiting
-- for each kind of match (counts only, no names), after how many seconds two of them start without
-- a third, and the weekly match hour if it has been moved (meta 'match_hour', for example
-- {"day": 0, "hour": 20, "minutes": 60, "tz": "America/New_York"}, day 0 = Sunday).
create or replace function public.online_now()
 returns jsonb language sql stable security definer set search_path to 'public'
as $$
  select jsonb_build_object(
    'waiting', (select coalesce(jsonb_object_agg(mode, n), '{}'::jsonb) from (select mode, count(*) as n from queue where room_id is null and heartbeat > now() - interval '30 seconds' and user_id is distinct from auth.uid() group by mode) q),
    'pair_after', (select value from meta where key = 'pair_after'),
    'match_hour', (select value from meta where key = 'match_hour'))
$$;
revoke all on function public.online_now() from public, anon;
grant execute on function public.online_now() to authenticated;
