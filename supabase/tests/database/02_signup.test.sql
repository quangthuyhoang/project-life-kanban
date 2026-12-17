-- Sign-up defaults: a new auth user gets a profile, a private Life Inbox, owner membership and columns.
-- Runs in a transaction that is rolled back, so the test data never persists.
begin;

select plan(22);

-- A Google-style sign-up with profile metadata ------------------------------

insert into auth.users (id, email, raw_user_meta_data) values (
  '00000000-0000-0000-0000-00000000000b',
  'test.user@example.com',
  '{"full_name": "Test User", "avatar_url": "https://example.com/a.png"}'
);

select is(
  (select display_name from public.profiles where id = '00000000-0000-0000-0000-00000000000b'),
  'Test User',
  'profile display_name comes from full_name'
);

select is(
  (select avatar_url from public.profiles where id = '00000000-0000-0000-0000-00000000000b'),
  'https://example.com/a.png',
  'profile avatar_url comes from metadata'
);

select is(
  (select count(*) from public.projects
   where created_by = '00000000-0000-0000-0000-00000000000b' and is_private_inbox),
  1::bigint,
  'exactly one private inbox is created'
);

select results_eq(
  $$
    select name, kind::text, icon from public.projects
    where created_by = '00000000-0000-0000-0000-00000000000b' and is_private_inbox
  $$,
  $$ values ('Life Inbox', 'personal', '📥') $$,
  'the inbox is a personal project called Life Inbox'
);

select results_eq(
  $$
    select m.user_id::text, m.role::text from public.project_members m
    join public.projects p on p.id = m.project_id
    where p.created_by = '00000000-0000-0000-0000-00000000000b' and p.is_private_inbox
  $$,
  $$ values ('00000000-0000-0000-0000-00000000000b', 'owner') $$,
  'the user is the only member of their inbox, as owner'
);

select results_eq(
  $$
    select c.slug, c.category::text from public.board_columns c
    join public.projects p on p.id = c.project_id
    where p.created_by = '00000000-0000-0000-0000-00000000000b' and p.is_private_inbox
    order by c.position
  $$,
  $$ values ('needs-review', 'inbox'), ('to-do', 'todo'), ('waiting', 'blocked'), ('done', 'done') $$,
  'the inbox gets the four life_inbox columns in order'
);

-- Name fallbacks ------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000c', 'no.metadata@example.com');

select is(
  (select display_name from public.profiles where id = '00000000-0000-0000-0000-00000000000c'),
  'no.metadata',
  'without metadata, display_name falls back to the email prefix'
);

insert into auth.users (id, email, raw_user_meta_data) values (
  '00000000-0000-0000-0000-00000000000d',
  'empty.name@example.com',
  '{"full_name": "", "name": "Short Name"}'
);

select is(
  (select display_name from public.profiles where id = '00000000-0000-0000-0000-00000000000d'),
  'Short Name',
  'an empty full_name falls through to name'
);

-- Phone sign-up: no email and no metadata must not block the account.
insert into auth.users (id, phone) values ('00000000-0000-0000-0000-00000000000e', '15551234567');

select is(
  (select display_name from public.profiles where id = '00000000-0000-0000-0000-00000000000e'),
  '',
  'without email or metadata, display_name is empty and sign-up still succeeds'
);

-- Other templates (reused by the API in Phase 1) ----------------------------

insert into public.projects (id, name, kind, created_by) values
  ('10000000-0000-0000-0000-00000000000b', 'Work', 'business', '00000000-0000-0000-0000-00000000000b'),
  ('10000000-0000-0000-0000-00000000000c', 'Home', 'personal', '00000000-0000-0000-0000-00000000000b');

select public.create_default_columns('10000000-0000-0000-0000-00000000000b', 'business');
select public.create_default_columns('10000000-0000-0000-0000-00000000000c', 'family');

select results_eq(
  $$
    select slug, category::text from public.board_columns
    where project_id = '10000000-0000-0000-0000-00000000000b' order by position
  $$,
  $$
    values ('backlog', 'backlog'), ('to-do', 'todo'), ('in-progress', 'in_progress'),
           ('pending-approval', 'pending_approval'), ('done', 'done')
  $$,
  'the business template creates five columns in order'
);

select results_eq(
  $$
    select slug, category::text from public.board_columns
    where project_id = '10000000-0000-0000-0000-00000000000c' order by position
  $$,
  $$ values ('to-do', 'todo'), ('doing', 'in_progress'), ('done', 'done') $$,
  'the family template creates three columns in order'
);

select throws_ok(
  $$ select public.create_default_columns('10000000-0000-0000-0000-00000000000b', 'nope') $$,
  'P0001',
  'unknown column template: nope',
  'an unknown template raises'
);

-- Clients can't call either function ----------------------------------------

select ok(
  not has_function_privilege('anon', 'public.create_default_columns(uuid, text)', 'execute'),
  'anon cannot execute create_default_columns'
);
select ok(
  not has_function_privilege('authenticated', 'public.create_default_columns(uuid, text)', 'execute'),
  'authenticated cannot execute create_default_columns'
);
select ok(
  not has_function_privilege('anon', 'public.handle_new_user()', 'execute'),
  'anon cannot execute handle_new_user'
);
select ok(
  not has_function_privilege('authenticated', 'public.handle_new_user()', 'execute'),
  'authenticated cannot execute handle_new_user'
);
select ok(
  not has_function_privilege('authenticated', 'public.delete_private_inbox()', 'execute'),
  'authenticated cannot execute delete_private_inbox'
);

set local role authenticated;

select throws_ok(
  $$ select public.create_default_columns('10000000-0000-0000-0000-00000000000b', 'business') $$,
  '42501',
  null,
  'calling create_default_columns as authenticated is denied'
);

reset role;

-- The denied call above must not have added anything.
select is(
  (select count(*) from public.board_columns where project_id = '10000000-0000-0000-0000-00000000000b'),
  5::bigint,
  'the business project still has exactly five columns'
);

-- Account deletion ----------------------------------------------------------

-- The inbox would otherwise block deleting the profile (projects.created_by has no on-delete action).
select lives_ok(
  $$ delete from auth.users where id = '00000000-0000-0000-0000-00000000000c' $$,
  'a user with only their Life Inbox can be deleted'
);

select is(
  (select count(*) from public.projects where created_by = '00000000-0000-0000-0000-00000000000c'),
  0::bigint,
  'deleting the user removes their private inbox'
);

-- User b created the Work and Home projects above, which are not inboxes and have no owner row to
-- protect, so deleting b succeeds and the projects stay behind with a null creator (see 06_account_deletion).
select lives_ok(
  $$ delete from auth.users where id = '00000000-0000-0000-0000-00000000000b' $$,
  'a user who created non-inbox projects can be deleted; the projects keep existing'
);

select * from finish();
rollback;
