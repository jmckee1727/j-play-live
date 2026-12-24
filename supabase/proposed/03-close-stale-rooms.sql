-- PROPOSED, NOT APPLIED to the live service (needs John's yes). Stands alone; the extension works with or without it.
-- Games nobody finished still say "playing" (9 on Dec 24). Close the ones older than six hours.
update public.rooms set status = 'abandoned', finished_at = now() where status = 'playing' and started_at < now() - interval '6 hours';
