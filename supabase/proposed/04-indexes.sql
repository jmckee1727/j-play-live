-- PROPOSED, NOT APPLIED to the live service (needs John's yes). Stands alone; the extension works with or without it.
-- The performance advisor's notes. None of this shows at today's size.
create index if not exists rooms_host_idx on public.rooms (host);
create index if not exists room_players_user_idx on public.room_players (user_id);
create index if not exists queue_room_idx on public.queue (room_id);
