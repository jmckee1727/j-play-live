-- Private game channels: a room's players, nobody else.
create policy "room members receive" on realtime.messages for select to authenticated using (public.can_use_topic(realtime.topic()));
create policy "room members send" on realtime.messages for insert to authenticated with check (public.can_use_topic(realtime.topic()));
