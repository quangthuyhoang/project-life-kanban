-- RLS: clients get read-only, membership-scoped access; anon sees nothing; writes are denied.
-- Runs in a transaction that is rolled back, so the test data never persists.
begin;

select plan(45);

-- Fixtures: users A and B (the signup trigger creates their profiles and inboxes) --------------

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'a@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'b@example.com');

-- Content in A's inbox so "sees rows" checks are meaningful.
create temporary table fx as
select p.id as project_id, c.id as column_id
from public.projects p
join public.board_columns c on c.project_id = p.id and c.slug = 'to-do'
where p.created_by = '00000000-0000-0000-0000-0000000000a1' and p.is_private_inbox;
grant select on fx to authenticated;

insert into public.cards (id, project_id, column_id, title, position, created_by)
select '20000000-0000-0000-0000-0000000000a1', project_id, column_id, 'A card', 1000,
       '00000000-0000-0000-0000-0000000000a1'
from fx;

insert into public.card_events (card_id, project_id, actor_id, origin, kind)
select '20000000-0000-0000-0000-0000000000a1', project_id,
       '00000000-0000-0000-0000-0000000000a1', 'user', 'created'
from fx;

insert into public.comments (project_id, card_id, author_type, author_id, body)
select project_id, '20000000-0000-0000-0000-0000000000a1', 'user',
       '00000000-0000-0000-0000-0000000000a1', 'A comment'
from fx;

insert into public.project_invites (project_id, role, token_hash, expires_at, created_by)
select project_id, 'viewer', 'hash-1', now() + interval '1 day',
       '00000000-0000-0000-0000-0000000000a1'
from fx;

insert into public.integrations (project_id, provider)
select project_id, 'github' from fx;

insert into public.today_items (user_id, day, card_id, rank) values
  ('00000000-0000-0000-0000-0000000000a1', current_date, '20000000-0000-0000-0000-0000000000a1', 1000);

insert into public.webhook_deliveries (delivery_id, event) values ('d-1', 'issues');

-- Structural checks --------------------------------------------------------------------------

select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity),
  0::bigint,
  'every public table has RLS enabled'
);

select is(
  (select count(*) from information_schema.role_table_grants
   where table_schema = 'public'
     and grantee in ('anon', 'authenticated')
     and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')),
  0::bigint,
  'anon and authenticated have no write privilege on any public table'
);

-- A policy without a grant denies every read, and a grant without a policy is one mistake from a leak.
select results_eq(
  $$ select c.relname::text from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and has_any_column_privilege('authenticated', c.oid, 'SELECT')
     order by 1 $$,
  $$ select distinct tablename::text from pg_policies
     where schemaname = 'public' and cmd = 'SELECT' and 'authenticated' = any (roles)
     order by 1 $$,
  'authenticated can select exactly the tables that have a read policy'
);

select is(
  (select count(*) from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
     and has_any_column_privilege('anon', c.oid, 'SELECT')),
  0::bigint,
  'anon has no read privilege on any public table'
);

select is(
  (select string_agg(tablename::text, ',' order by tablename::text collate "C")
   from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'),
  'board_columns,cards,comments,project_members,projects,today_items',
  'the Realtime publication contains exactly the five board tables and today_items'
);

-- Realtime applies no row-level security to DELETE events: each subscriber gets the deleted row's
-- replica identity, so these are what anyone at all can learn from one.
select is(
  (select string_agg(identity, ' ' order by identity collate "C") from (
     select c.relname::text || '(' || string_agg(a.attname::text, ',' order by a.attname::text collate "C") || ')'
       as identity
     from pg_publication_tables t
     join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
     join pg_index i on i.indrelid = c.oid
       and case c.relreplident when 'd' then i.indisprimary when 'i' then i.indisreplident end
     join pg_attribute a on a.attrelid = c.oid and a.attnum = any (i.indkey)
     where t.pubname = 'supabase_realtime' and t.schemaname = 'public'
     group by c.relname
   ) as published),
  'board_columns(id) cards(id) comments(id) project_members(replica_id) projects(id) today_items(replica_id)',
  'a DELETE event names only ids, and nothing about whose membership or Today item it was'
);

-- REPLICA IDENTITY FULL would put whole rows in the change stream.
select is(
  (select count(*) from pg_publication_tables t
   join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
   where t.pubname = 'supabase_realtime' and c.relreplident not in ('d', 'i')),
  0::bigint,
  'no published table has a full or empty replica identity'
);

select ok(
  not has_function_privilege('anon', 'public.is_member(uuid, public.member_role)', 'execute'),
  'anon cannot execute is_member'
);
select ok(
  has_function_privilege('authenticated', 'public.is_member(uuid, public.member_role)', 'execute'),
  'authenticated can execute is_member'
);
select ok(
  not has_function_privilege('anon', 'public.shares_project_with(uuid)', 'execute'),
  'anon cannot execute shares_project_with'
);
select ok(
  has_function_privilege('authenticated', 'public.shares_project_with(uuid)', 'execute'),
  'authenticated can execute shares_project_with'
);

-- As A: own data only -------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);

select is((select count(*) from public.projects), 1::bigint, 'A sees exactly one project');
select is(
  (select created_by::text from public.projects),
  '00000000-0000-0000-0000-0000000000a1',
  'the project A sees is A''s inbox'
);
select results_eq(
  $$ select id::text from public.profiles $$,
  $$ values ('00000000-0000-0000-0000-0000000000a1') $$,
  'A sees A''s profile but not B''s'
);
select is((select count(*) from public.cards), 1::bigint, 'A sees A''s card');
select is((select count(*) from public.project_invites), 1::bigint, 'A (owner) sees A''s invites');
select lives_ok(
  $$ select id, project_id, role, locked_email, max_uses, uses, expires_at, created_by, revoked_at, created_at
     from public.project_invites $$,
  'A (owner) can read every invite column but the token hash'
);
select throws_ok(
  $$ select token_hash from public.project_invites $$,
  '42501', 'permission denied for table project_invites', 'A (owner) cannot read an invite''s token hash'
);
select is((select count(*) from public.integrations), 1::bigint, 'A (owner) sees A''s integrations');
select is((select count(*) from public.today_items), 1::bigint, 'A sees A''s today items');
select throws_ok(
  $$ select 1 from public.webhook_deliveries $$,
  '42501', 'permission denied for table webhook_deliveries', 'A cannot read webhook deliveries'
);

select throws_ok(
  $$ insert into public.cards (project_id, column_id, title, position, created_by)
     select project_id, column_id, 'sneaky', 1, '00000000-0000-0000-0000-0000000000a1' from fx $$,
  '42501', 'permission denied for table cards', 'A cannot insert cards (privilege revoked, not just RLS)'
);
select throws_ok(
  $$ update public.projects set name = 'renamed' $$,
  '42501', 'permission denied for table projects', 'A cannot update projects (privilege revoked, not just RLS)'
);

reset role;

-- As B: only B's inbox -------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-0000000000b1', 'role', 'authenticated')::text, true);

select results_eq(
  $$ select created_by::text from public.projects $$,
  $$ values ('00000000-0000-0000-0000-0000000000b1') $$,
  'B sees only B''s inbox'
);
select is((select count(*) from public.cards), 0::bigint, 'B cannot see A''s cards yet');
select is((select count(*) from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'),
  0::bigint, 'B cannot see A''s profile yet');
select is((select count(*) from public.board_columns), 4::bigint, 'B sees only B''s own four columns');
select is((select count(*) from public.card_events), 0::bigint, 'B cannot see A''s card events yet');
select is((select count(*) from public.comments), 0::bigint, 'B cannot see A''s comments yet');
select results_eq(
  $$ select user_id::text from public.project_members $$,
  $$ values ('00000000-0000-0000-0000-0000000000b1') $$,
  'B sees only B''s own membership row'
);

reset role;

-- anon -----------------------------------------------------------------------------------------

set local role anon;

select throws_ok(
  $$ select 1 from public.projects $$,
  '42501', 'permission denied for table projects', 'anon cannot read projects'
);
select throws_ok(
  $$ select 1 from public.cards $$,
  '42501', 'permission denied for table cards', 'anon cannot read cards'
);
select throws_ok(
  $$ select 1 from public.profiles $$,
  '42501', 'permission denied for table profiles', 'anon cannot read profiles'
);

reset role;

-- Share A's inbox with B as viewer (as postgres, standing in for the API) ----------------------

insert into public.project_members (project_id, user_id, role, added_by)
select project_id, '00000000-0000-0000-0000-0000000000b1', 'viewer',
       '00000000-0000-0000-0000-0000000000a1'
from fx;

-- B's own Today row in the shared project, to prove today_items stay private per user.
insert into public.today_items (user_id, day, card_id, rank) values
  ('00000000-0000-0000-0000-0000000000b1', current_date, '20000000-0000-0000-0000-0000000000a1', 1000);

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-0000000000b1', 'role', 'authenticated')::text, true);

select is(
  (select count(*) from public.projects where created_by = '00000000-0000-0000-0000-0000000000a1'),
  1::bigint, 'B now sees A''s project'
);
select is(
  (select count(*) from public.board_columns where project_id = (select project_id from fx)),
  4::bigint, 'B sees A''s columns'
);
select is((select count(*) from public.cards), 1::bigint, 'B sees A''s card');
select is(
  (select count(*) from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'),
  1::bigint, 'B sees A''s profile once they share a project'
);
select is((select count(*) from public.card_events), 1::bigint, 'B sees A''s card event');
select is((select count(*) from public.comments), 1::bigint, 'B sees A''s comment');
select is(
  (select count(*) from public.project_members where project_id = (select project_id from fx)),
  2::bigint, 'B sees both members of A''s project'
);
select lives_ok(
  $$ select project_id, user_id, role, added_by, added_at from public.project_members $$,
  'B can read every membership column but the replica id'
);
select throws_ok(
  $$ select replica_id from public.project_members $$,
  '42501', 'permission denied for table project_members', 'B cannot read a membership''s replica id'
);
select is((select count(*) from public.project_invites), 0::bigint, 'B (viewer) cannot see invites');
select is((select count(*) from public.integrations), 0::bigint, 'B (viewer) cannot see integrations');
select results_eq(
  $$ select user_id::text from public.today_items $$,
  $$ values ('00000000-0000-0000-0000-0000000000b1') $$,
  'B sees only B''s today items, not A''s, despite the shared project'
);

reset role;

select * from finish();
rollback;
