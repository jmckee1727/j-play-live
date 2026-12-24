-- PROPOSED, NOT APPLIED to the live service (needs John's yes). Stands alone; the extension works with or without it.
-- A quiet queue still makes games: an unrated player who has waited 45 seconds is matched
-- with one other instead of two. Ranked stays at three, so ratings mean the same thing.
create or replace function public.match_me()
 returns uuid language plpgsql security definer set search_path to 'public'
as $function$
declare me queue; picks uuid[]; g integer; rid uuid; maxid integer; i integer; nm text; need integer;
begin
  update queue set heartbeat = now() where user_id = auth.uid() returning * into me;
  if me is null then return null; end if;
  if me.room_id is not null then return me.room_id; end if;
  delete from queue where (heartbeat < now() - interval '30 seconds' and room_id is null) or (room_id is not null and heartbeat < now() - interval '5 minutes');
  select array_agg(user_id) into picks from (select user_id from queue where mode = me.mode and room_id is null order by joined_at limit 3 for update skip locked) s;
  need := case when me.mode = 'unrated' and me.joined_at < now() - make_interval(secs => coalesce((select (value #>> '{}')::integer from meta where key = 'pair_after'), 45)) then 2 else 3 end;
  if picks is null or array_length(picks, 1) < need or not (auth.uid() = any(picks)) then return null; end if;
  select (value #>> '{}')::integer into maxid from meta where key = 'max_game_id';
  select id into g from generate_series(3000, maxid) as id
    where not exists (select 1 from played p where p.archive_game_id = id and p.user_id = any(picks))
    order by random() limit 1;
  insert into rooms (host, mode, status, archive_game_id, started_at) values (picks[1], me.mode, 'playing', g, now()) returning id into rid;
  for i in 1..array_length(picks, 1) loop
    select name into nm from profiles where id = picks[i];
    insert into room_players (room_id, user_id, seat, name) values (rid, picks[i], i - 1, nm);
  end loop;
  update queue set room_id = rid where user_id = any(picks);
  return (select room_id from queue where user_id = auth.uid());
end $function$;

insert into public.meta values ('pair_after', '45') on conflict (key) do nothing;
