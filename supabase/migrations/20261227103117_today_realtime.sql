-- Publishes today_items to Realtime, so a new order or pin shows on the owner's other devices.
--
-- Row-level security limits INSERT and UPDATE events to the row's owner, but Realtime cannot apply it to DELETE
-- events: every subscriber gets the replica identity of a deleted row. The primary key (user_id, day, card_id) would
-- tell any signed-in user who unpinned which card, so a random column that means nothing stands in as the identity.
alter table public.today_items add column replica_id uuid not null default gen_random_uuid();
alter table public.today_items add constraint today_items_replica_id_key unique (replica_id);
alter table public.today_items replica identity using index today_items_replica_id_key;

alter publication supabase_realtime add table public.today_items;
