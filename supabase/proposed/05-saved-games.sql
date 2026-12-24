-- PROPOSED, NOT APPLIED to the live service (needs John's yes). Stands alone; the extension works with or without it.
-- Play against people who aren't online: a finished game that its player has offered to others can
-- be played against by anyone who hasn't played it (ghost.js has the 123 characters of a run: which
-- clues they rang in on, when, right or wrong, and wagers; never what they said). Others see the
-- player's name and score, as on the leaderboard. Offering is a choice in the extension, off until
-- made; withdraw_games() takes everything back, and deleting the account does too.
create table if not exists public.saved_games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  archive_game_id integer not null check (archive_game_id between 1 and 100000),
  run text not null check (run ~ '^1[A-Za-z0-9_-]{122}$'),
  score integer not null check (score between -1000000 and 1000000),
  created_at timestamptz not null default now(),
  unique (user_id, archive_game_id)
);
create table if not exists public.saved_game_plays (
  id bigint generated always as identity primary key,
  saved_game uuid not null references public.saved_games (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  score integer not null check (score between -1000000 and 1000000),
  their_score integer not null check (their_score between -1000000 and 1000000),
  played_at timestamptz not null default now(),
  seen boolean not null default false,
  unique (saved_game, user_id)
);
create index if not exists saved_games_game_idx on public.saved_games (archive_game_id);
create index if not exists saved_game_plays_user_idx on public.saved_game_plays (user_id);
-- Read and written only through the functions below.
alter table public.saved_games enable row level security;
alter table public.saved_game_plays enable row level security;
revoke all on public.saved_games, public.saved_game_plays from anon, authenticated;

create or replace function public.offer_game(p_game integer, p_run text, p_score integer) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if (select count(*) from saved_games where user_id = auth.uid() and created_at > now() - interval '1 day') >= 60 then raise exception 'that is a lot of games for one day'; end if;
  insert into saved_games (user_id, archive_game_id, run, score) values (auth.uid(), p_game, p_run, p_score)
    on conflict (user_id, archive_game_id) do nothing;      -- the first time through a game is the honest one
end $$;
create or replace function public.withdraw_games() returns void language sql security definer set search_path to 'public' as $$
  delete from saved_games where user_id = auth.uid();
$$;
-- One saved game by its id, for the page it is played on.
create or replace function public.saved_game(p_id uuid) returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('id', g.id, 'game', g.archive_game_id, 'name', p.name, 'score', g.score, 'run', g.run)
    from saved_games g join profiles p on p.id = g.user_id where g.id = p_id and auth.uid() is not null;
$$;
-- Someone to play now: a game of someone else's that the caller has neither played nor played against,
-- one that nobody has taken on yet if there is one, else the least played, the newest first.
create or replace function public.find_saved_game() returns jsonb language sql stable security definer set search_path to 'public' as $$
  select saved_game(g.id) from saved_games g
    where auth.uid() is not null and g.user_id <> auth.uid()
      and not exists (select 1 from played d where d.user_id = auth.uid() and d.archive_game_id = g.archive_game_id)
      and not exists (select 1 from saved_game_plays x where x.saved_game = g.id and x.user_id = auth.uid())
    order by (select count(*) from saved_game_plays x where x.saved_game = g.id), g.created_at desc limit 1;
$$;
create or replace function public.finish_saved_game(p_id uuid, p_score integer, p_their_score integer) returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into saved_game_plays (saved_game, user_id, score, their_score)
    select g.id, auth.uid(), p_score, p_their_score from saved_games g where g.id = p_id and g.user_id <> auth.uid()
    on conflict (saved_game, user_id) do nothing;
end $$;
-- For the setup screen: how many saved games are waiting for the caller, whether the caller's own are
-- offered, and who has played against them since the last look (told once).
create or replace function public.saved_games_home() returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare news jsonb;
begin
  if auth.uid() is null then return null; end if;
  with fresh as (
    update saved_game_plays x set seen = true from saved_games g, profiles p
      where g.id = x.saved_game and g.user_id = auth.uid() and p.id = x.user_id and not x.seen
      returning p.name, g.archive_game_id as game, x.score, x.their_score as yours, x.played_at)
  select coalesce(jsonb_agg(to_jsonb(fresh) order by played_at desc), '[]'::jsonb) into news from fresh;
  return jsonb_build_object('news', news,
    'mine', (select count(*) from saved_games where user_id = auth.uid()),
    'open', (select count(*) from saved_games g where g.user_id <> auth.uid()
        and not exists (select 1 from played d where d.user_id = auth.uid() and d.archive_game_id = g.archive_game_id)
        and not exists (select 1 from saved_game_plays x where x.saved_game = g.id and x.user_id = auth.uid())));
end $$;
revoke all on function public.offer_game(integer, text, integer), public.withdraw_games(), public.saved_game(uuid), public.find_saved_game(), public.finish_saved_game(uuid, integer, integer), public.saved_games_home() from public, anon;
grant execute on function public.offer_game(integer, text, integer), public.withdraw_games(), public.saved_game(uuid), public.find_saved_game(), public.finish_saved_game(uuid, integer, integer), public.saved_games_home() to authenticated;
