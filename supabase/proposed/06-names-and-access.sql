-- PROPOSED, NOT APPLIED to the live service (needs John's yes). Stands alone; the extension works with or without it.
-- 1. The names of second and third players at one keyboard are kept as "Player 2" and "Player 3".
--    The extension does this itself from 0.22.0 on; this covers older versions still in use,
--    and the rows already stored (the update at the end changes data: it can't be undone).
-- 2. Results are read by their own player. Nothing in the extension reads anyone else's.
-- 3. A profile is made only by the sign-up function; it always starts from the defaults.
-- 4. The newest game number moves up at most 100 at a time (so a few quiet weeks don't leave it stuck).

-- The people at the keyboard come after the show's contestants in the list, and there are players - 1 of them.
create or replace function public.plain_names(p_opponents jsonb, p_people integer) returns jsonb language sql immutable set search_path to 'public' as $$
  select case when jsonb_typeof(p_opponents) = 'array' then coalesce((select jsonb_agg(
      case when i > n - p_people and jsonb_typeof(o) = 'object' then jsonb_set(o, '{name}', to_jsonb('Player ' || (i - (n - p_people) + 1))) else o end order by i)
    from (select o, i, jsonb_array_length(p_opponents) as n from jsonb_array_elements(p_opponents) with ordinality as t(o, i)) x), '[]'::jsonb) else p_opponents end;
$$;
create or replace function public.results_plain_names() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.mode = 'local' then new.opponents := plain_names(new.opponents, greatest(coalesce(new.players, 1) - 1, 0)); end if;
  return new;
end $$;
drop trigger if exists results_plain_names on public.results;
create trigger results_plain_names before insert on public.results for each row execute function public.results_plain_names();

drop policy if exists "results are readable" on public.results;
drop policy if exists "own results" on public.results;
create policy "own results" on public.results for select to authenticated using (auth.uid() = user_id);

drop policy if exists "own profile insert" on public.profiles;
revoke insert on public.profiles from anon, authenticated;

create or replace function public.note_max_game(p_id integer) returns void language plpgsql security definer set search_path to 'public' as $$
declare cur integer;
begin
  select (value #>> '{}')::integer into cur from meta where key = 'max_game_id';
  if p_id > cur and p_id <= cur + 100 then update meta set value = to_jsonb(p_id) where key = 'max_game_id'; end if;
end $$;
revoke execute on function public.plain_names(jsonb, integer), public.results_plain_names() from public, anon;

-- The rows already there. To look first:  select id, players, opponents from results where mode = 'local';
update public.results set opponents = public.plain_names(opponents, greatest(coalesce(players, 1) - 1, 0)) where mode = 'local';
