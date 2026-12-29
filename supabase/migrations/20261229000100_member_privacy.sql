-- Closes two leaks before anyone can be removed from a project or sent an invite.
--
-- Realtime cannot apply row-level security to DELETE events: every subscriber gets the replica identity of a deleted
-- row. The primary key (project_id, user_id) would tell any signed-in user who was removed from which project, so a
-- random column that means nothing stands in as the identity.
alter table public.project_members add column replica_id uuid not null default gen_random_uuid();
alter table public.project_members add constraint project_members_replica_id_key unique (replica_id);
alter table public.project_members replica identity using index project_members_replica_id_key;

-- Realtime matches a DELETE filter against the whole replica identity, so a member who had saved a co-member's
-- replica_id could still learn of their removal after leaving. No client reads it, and a filter is only accepted on a
-- readable column. A column added later needs its own grant.
revoke select on public.project_members from authenticated;
grant select (project_id, user_id, role, added_by, added_at) on public.project_members to authenticated;

-- Nothing reads an invite's token hash through Supabase, so owners may select every column but that one. A column
-- added later needs its own grant. The revoke comes first: a column grant cannot narrow a table-wide one.
revoke select on public.project_invites from authenticated;
grant select (id, project_id, role, locked_email, max_uses, uses, expires_at, created_by, revoked_at, created_at)
  on public.project_invites to authenticated;
