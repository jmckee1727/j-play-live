-- The online service's database, as it runs today (read from the live project on Dec 24, 2026).
-- For reading and for the local test copy (test/online/local); it is not applied to anything by itself.
-- Proposed changes live next to it, in supabase/proposed/.
create extension if not exists citext with schema public;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name public.citext not null unique,
  created_at timestamptz not null default now(),
  last_seen timestamptz,
  elo integer not null default 1200,
  ranked_games integer not null default 0,
  ranked_firsts integer not null default 0,
  ranked_seconds integer not null default 0,
  ranked_thirds integer not null default 0,
  ranked_coryat_sum bigint not null default 0,
  online_games integer not null default 0,
  online_coryat_sum bigint not null default 0,
  best_coryat integer,
  constraint profiles_name_shape check (length(name::text) >= 2 and length(name::text) <= 20 and name ~ '^[A-Za-z0-9][A-Za-z0-9 _.''-]*[A-Za-z0-9.]$'::public.citext)
);
create table public.results (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  archive_game_id integer not null,
  mode text not null check (mode in ('solo', 'local', 'custom', 'unrated', 'ranked')),
  room_id uuid, local_id text,
  played_at timestamptz not null default now(),
  score integer not null, coryat integer, place integer, players integer,
  won boolean not null default false, answered integer, correct integer, dd jsonb, fj jsonb, opponents jsonb,
  unique (user_id, local_id)
);
create index results_user_idx on public.results (user_id, played_at desc);
create table public.played (
  user_id uuid not null references public.profiles(id) on delete cascade,
  archive_game_id integer not null,
  played_at timestamptz not null default now(),
  primary key (user_id, archive_game_id)
);
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  host uuid not null references public.profiles(id) on delete cascade,
  mode text not null check (mode in ('custom', 'unrated', 'ranked')),
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'done', 'abandoned')),
  archive_game_id integer,
  settings jsonb not null default '{}',
  created_at timestamptz not null default now(), started_at timestamptz, finished_at timestamptz, ratings jsonb
);
create table public.room_players (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  seat integer not null, name text not null,
  joined_at timestamptz not null default now(),
  ready boolean not null default false, mic text,
  primary key (room_id, user_id)
);
create table public.queue (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  mode text not null check (mode in ('unrated', 'ranked')),
  elo integer not null default 1200,
  joined_at timestamptz not null default now(), heartbeat timestamptz not null default now(),
  room_id uuid references public.rooms(id) on delete set null
);
create table public.meta (key text primary key, value jsonb not null);

create view public.leaderboard as
  select id, name, elo, ranked_games, ranked_firsts, ranked_seconds, ranked_thirds,
    case when ranked_games > 0 then (ranked_coryat_sum / ranked_games)::integer end as avg_coryat, online_games,
    case when online_games > 0 then (online_coryat_sum / online_games)::integer end as avg_online_coryat, best_coryat
  from public.profiles where ranked_games > 0 order by elo desc, ranked_games desc limit 100;

create function public.random_code() returns text language sql set search_path to 'public' as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + floor(random() * 24)::int, 1), '') from generate_series(1, 6);
$$;
create function public.is_member(p_room uuid) returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from room_players rp where rp.room_id = p_room and rp.user_id = auth.uid());
$$;
create function public.can_use_topic(p_topic text) returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from room_players rp where rp.user_id = auth.uid() and 'room:' || rp.room_id::text = p_topic);
$$;
create function public.room_state(p_room uuid) returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'room', to_jsonb(r),
    'players', coalesce((select jsonb_agg(jsonb_build_object('user_id', rp.user_id, 'seat', rp.seat, 'name', rp.name, 'elo', p.elo, 'ranked_games', p.ranked_games, 'ready', rp.ready, 'mic', rp.mic) order by rp.seat)
                        from room_players rp join profiles p on p.id = rp.user_id where rp.room_id = r.id), '[]'::jsonb))
  from rooms r where r.id = p_room and exists (select 1 from room_players m where m.room_id = r.id and m.user_id = auth.uid());
$$;
create function public.leave_lobbies() returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update rooms set status = 'abandoned' where host = auth.uid() and status = 'lobby';
  delete from room_players where user_id = auth.uid() and room_id in (select id from rooms where status in ('lobby', 'abandoned'));
end $$;
create function public.create_room(p_game integer, p_settings jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r rooms; nm text; c text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select name into nm from profiles where id = auth.uid();
  perform leave_lobbies();
  loop
    c := random_code();
    exit when not exists (select 1 from rooms where code = c and status in ('lobby', 'playing'));
  end loop;
  insert into rooms (code, host, mode, archive_game_id, settings) values (c, auth.uid(), 'custom', p_game, coalesce(p_settings, '{}'::jsonb)) returning * into r;
  insert into room_players (room_id, user_id, seat, name) values (r.id, auth.uid(), 0, nm);
  return room_state(r.id);
end $$;
create function public.join_room(p_code text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r rooms; nm text; n integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into r from rooms where code = upper(trim(p_code)) and status = 'lobby' for update;
  if r is null then raise exception 'no lobby with that code'; end if;
  select name into nm from profiles where id = auth.uid();
  if exists (select 1 from room_players where room_id = r.id and user_id = auth.uid()) then return room_state(r.id); end if;
  perform leave_lobbies();
  select count(*) into n from room_players where room_id = r.id;
  if n >= 3 then raise exception 'that lobby is full'; end if;
  insert into room_players (room_id, user_id, seat, name) values (r.id, auth.uid(), n, nm);
  return room_state(r.id);
end $$;
create function public.set_room(p_room uuid, p_game integer, p_settings jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  update rooms set archive_game_id = coalesce(p_game, archive_game_id), settings = coalesce(p_settings, settings) where id = p_room and host = auth.uid() and status = 'lobby';
  return room_state(p_room);
end $$;
create function public.set_player_status(p_room uuid, p_ready boolean, p_mic text) returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update room_players set ready = coalesce(p_ready, ready), mic = coalesce(p_mic, mic) where room_id = p_room and user_id = auth.uid();
  return room_state(p_room);
end $$;
create function public.start_room(p_room uuid) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare n integer; notready integer;
begin
  select count(*) into n from room_players where room_id = p_room;
  if n < 2 then raise exception 'need at least two players'; end if;
  select count(*) into notready from room_players where room_id = p_room and user_id <> auth.uid() and not ready;
  if notready > 0 then raise exception 'not everyone is ready'; end if;
  update rooms set status = 'playing', started_at = now() where id = p_room and host = auth.uid() and status = 'lobby';
  return room_state(p_room);
end $$;
create function public.leave_room(p_room uuid) returns void language plpgsql security definer set search_path to 'public' as $$
declare r rooms;
begin
  select * into r from rooms where id = p_room for update;
  if r is null then return; end if;
  if r.host = auth.uid() and r.status = 'lobby' then update rooms set status = 'abandoned' where id = r.id; end if;
  if r.status = 'lobby' or r.status = 'abandoned' then delete from room_players where room_id = r.id and user_id = auth.uid(); end if;
  -- reseat the rest
  with s as (select user_id, row_number() over (order by seat) - 1 as seat from room_players where room_id = r.id)
  update room_players rp set seat = s.seat from s where rp.room_id = r.id and rp.user_id = s.user_id;
end $$;
create function public.abandon_room(p_room uuid) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update rooms set status = 'abandoned', finished_at = now() where id = p_room and status in ('lobby', 'playing')
    and exists (select 1 from room_players where room_id = p_room and user_id = auth.uid());
end $$;
create function public.enqueue(p_mode text) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_mode not in ('unrated', 'ranked') then raise exception 'bad mode'; end if;
  perform leave_lobbies();
  insert into queue (user_id, mode, elo) values (auth.uid(), p_mode, (select elo from profiles where id = auth.uid()))
    on conflict (user_id) do update set mode = excluded.mode, joined_at = now(), heartbeat = now(), room_id = null;
end $$;
create function public.dequeue() returns void language sql security definer set search_path to 'public' as $$
  delete from queue where user_id = auth.uid();
$$;
create function public.match_me() returns uuid language plpgsql security definer set search_path to 'public' as $$
declare me queue; picks uuid[]; g integer; rid uuid; maxid integer; i integer; nm text;
begin
  update queue set heartbeat = now() where user_id = auth.uid() returning * into me;
  if me is null then return null; end if;
  if me.room_id is not null then return me.room_id; end if;
  delete from queue where (heartbeat < now() - interval '30 seconds' and room_id is null) or (room_id is not null and heartbeat < now() - interval '5 minutes');
  select array_agg(user_id) into picks from (select user_id from queue where mode = me.mode and room_id is null order by joined_at limit 3 for update skip locked) s;
  if picks is null or array_length(picks, 1) < 3 then return null; end if;
  select (value #>> '{}')::integer into maxid from meta where key = 'max_game_id';
  select id into g from generate_series(3000, maxid) as id
    where not exists (select 1 from played p where p.archive_game_id = id and p.user_id = any(picks))
    order by random() limit 1;
  insert into rooms (host, mode, status, archive_game_id, started_at) values (picks[1], me.mode, 'playing', g, now()) returning id into rid;
  for i in 1..3 loop
    select name into nm from profiles where id = picks[i];
    insert into room_players (room_id, user_id, seat, name) values (rid, picks[i], i - 1, nm);
  end loop;
  update queue set room_id = rid where user_id = any(picks);
  return (select room_id from queue where user_id = auth.uid());
end $$;
create function public.reroll_game(p_room uuid) returns integer language plpgsql security definer set search_path to 'public' as $$
declare g integer; maxid integer;
begin
  if not exists (select 1 from rooms where id = p_room and host = auth.uid() and status = 'playing' and mode in ('unrated', 'ranked')) then raise exception 'not the host'; end if;
  select (value #>> '{}')::integer into maxid from meta where key = 'max_game_id';
  select id into g from generate_series(3000, maxid) as id
    where not exists (select 1 from played p where p.archive_game_id = id and p.user_id in (select user_id from room_players where room_id = p_room))
      and id <> (select archive_game_id from rooms where id = p_room)
    order by random() limit 1;
  update rooms set archive_game_id = g where id = p_room;
  return g;
end $$;
create function public.note_max_game(p_id integer) returns void language plpgsql security definer set search_path to 'public' as $$
declare cur integer;
begin
  select (value #>> '{}')::integer into cur from meta where key = 'max_game_id';
  if p_id > cur and p_id < cur + 500 then update meta set value = to_jsonb(p_id) where key = 'max_game_id'; end if;
end $$;
create function public.sync_played(p_ids integer[]) returns integer[] language plpgsql security definer set search_path to 'public' as $$
begin
  insert into played (user_id, archive_game_id) select auth.uid(), unnest(p_ids) on conflict do nothing;
  return array(select archive_game_id from played where user_id = auth.uid() order by archive_game_id);
end $$;
create function public.finish_room(p_room uuid, p_results jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r rooms; n integer; e jsonb; k numeric; deltas jsonb := '{}'::jsonb; ids uuid[]; places integer[]; ratings integer[]; i integer; j integer; s numeric; ex numeric; d numeric; cnt integer; cory integer;
begin
  select * into r from rooms where id = p_room for update;
  if r is null or r.host <> auth.uid() then raise exception 'not the host'; end if;
  if r.status = 'done' then return coalesce(r.ratings, '{}'::jsonb); end if;
  if r.status <> 'playing' then raise exception 'room is not playing'; end if;
  n := jsonb_array_length(p_results);
  for e in select * from jsonb_array_elements(p_results) loop
    if not exists (select 1 from room_players where room_id = r.id and user_id = (e->>'user_id')::uuid) then raise exception 'not a member'; end if;
    insert into results (user_id, archive_game_id, mode, room_id, local_id, score, coryat, place, players, won, answered, correct, dd, fj, opponents)
      values ((e->>'user_id')::uuid, r.archive_game_id, r.mode, r.id, 'room:' || r.id::text, coalesce((e->>'score')::integer, 0), (e->>'coryat')::integer, (e->>'place')::integer, n,
              coalesce((e->>'won')::boolean, false), (e->>'answered')::integer, (e->>'correct')::integer, e->'dd', e->'fj', e->'opponents')
      on conflict (user_id, local_id) do nothing;
    insert into played (user_id, archive_game_id) values ((e->>'user_id')::uuid, r.archive_game_id) on conflict do nothing;
    update profiles set online_games = online_games + 1, online_coryat_sum = online_coryat_sum + coalesce((e->>'coryat')::integer, 0),
      best_coryat = greatest(coalesce(best_coryat, -1000000), coalesce((e->>'coryat')::integer, -1000000))
      where id = (e->>'user_id')::uuid;
  end loop;
  if r.mode = 'ranked' and n >= 2 then
    select array_agg((x->>'user_id')::uuid), array_agg((x->>'place')::integer) into ids, places from jsonb_array_elements(p_results) x;
    select array_agg(p.elo order by u.ord) into ratings from unnest(ids) with ordinality as u(id, ord) join profiles p on p.id = u.id;
    for i in 1..n loop
      d := 0;
      select ranked_games into cnt from profiles where id = ids[i];
      k := case when cnt < 10 then 48 else 32 end;
      for j in 1..n loop
        if i <> j then
          s := case when places[i] < places[j] then 1 when places[i] = places[j] then 0.5 else 0 end;
          ex := 1 / (1 + power(10, (ratings[j] - ratings[i]) / 400.0));
          d := d + k * (s - ex) / (n - 1);
        end if;
      end loop;
      select (x->>'coryat')::integer into cory from jsonb_array_elements(p_results) x where (x->>'user_id')::uuid = ids[i];
      update profiles set elo = elo + round(d)::integer, ranked_games = ranked_games + 1,
        ranked_firsts = ranked_firsts + case when places[i] = 1 then 1 else 0 end,
        ranked_seconds = ranked_seconds + case when places[i] = 2 then 1 else 0 end,
        ranked_thirds = ranked_thirds + case when places[i] = 3 then 1 else 0 end,
        ranked_coryat_sum = ranked_coryat_sum + coalesce(cory, 0)
        where id = ids[i];
      deltas := deltas || jsonb_build_object(ids[i]::text, jsonb_build_object('before', ratings[i], 'after', ratings[i] + round(d)::integer, 'delta', round(d)::integer));
    end loop;
  end if;
  update rooms set status = 'done', finished_at = now(), ratings = deltas where id = r.id;
  return deltas;
end $$;

-- Who may do what: tables are read through these policies, and written only by the functions above
-- (and by a signed-in player: their own name, last_seen, solo results and played list).
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated, service_role;
revoke execute on function public.leave_lobbies(), public.random_code() from authenticated;
revoke update on public.profiles from authenticated;
grant update (name, last_seen) on public.profiles to authenticated;

alter table public.profiles enable row level security;
alter table public.results enable row level security;
alter table public.played enable row level security;
alter table public.rooms enable row level security;
alter table public.room_players enable row level security;
alter table public.queue enable row level security;
alter table public.meta enable row level security;
create policy "profiles are readable" on public.profiles for select to anon, authenticated using (true);
create policy "own profile insert" on public.profiles for insert to authenticated with check (auth.uid() = id);
create policy "own profile update" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
create policy "results are readable" on public.results for select to authenticated using (true);
create policy "own offline results" on public.results for insert to authenticated with check (auth.uid() = user_id and mode in ('solo', 'local'));
create policy "own played" on public.played for select to authenticated using (auth.uid() = user_id);
create policy "own played insert" on public.played for insert to authenticated with check (auth.uid() = user_id);
create policy "members see their rooms" on public.rooms for select to authenticated using (public.is_member(id));
create policy "members see room players" on public.room_players for select to authenticated using (public.is_member(room_id));
create policy "own queue row" on public.queue for select to authenticated using (auth.uid() = user_id);
create policy "meta is readable" on public.meta for select to anon, authenticated using (true);
-- The game channel: only a room's players may send and hear (supabase/realtime.sql, once realtime has made its tables).
