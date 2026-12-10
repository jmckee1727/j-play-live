-- NOT APPLIED. A proposal for counting games without identifying anyone.
-- Apply only after John approves (it changes the live Supabase project
-- ckcgupksgfadhtyhycdl that online play uses).
--
-- One row per finished or abandoned game: no user id, no names, no clue
-- text, no IP (Supabase does not store the caller's address in the row).
-- Anyone may insert; nobody can read through the public API. John reads
-- the totals in the Supabase dashboard or through SQL.

create table if not exists public.game_counts (
    id          bigint generated always as identity primary key,
    at          timestamptz not null default now(),
    version     text        not null check (length(version) <= 16),
    board_kind  text        not null check (board_kind in ('archive', 'original', 'starter')),
    humans      smallint    not null check (humans between 1 and 8),
    online      boolean     not null default false,
    finished    boolean     not null,
    clues       smallint    not null check (clues between 0 and 61)
);

alter table public.game_counts enable row level security;

create policy "anyone can add a count"
    on public.game_counts for insert
    to anon, authenticated
    with check (at > now() - interval '5 minutes' and at < now() + interval '5 minutes');

-- No select, update or delete policy: rows are write-only from the client.

-- Weekly view for the dashboard (owner-only; not exposed to the API roles).
create or replace view public.game_counts_weekly
with (security_invoker = true) as
select date_trunc('week', at) as week,
       board_kind,
       count(*)                                  as games,
       count(*) filter (where finished)          as finished,
       round(avg(humans)::numeric, 2)            as avg_players,
       count(*) filter (where online)            as online_games
from public.game_counts
group by 1, 2
order by 1 desc, 2;

revoke all on public.game_counts_weekly from anon, authenticated;
