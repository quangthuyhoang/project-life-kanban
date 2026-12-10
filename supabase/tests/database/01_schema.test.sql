-- Schema tests for the core migration: tables exist, RLS is on, and the key integrity rules hold.
-- Runs in a transaction that is rolled back, so the test data never persists.
begin;

select plan(15);

-- Every MVP table exists ----------------------------------------------------

select has_table('public', 'profiles', 'profiles exists');
select has_table('public', 'projects', 'projects exists');
select has_table('public', 'project_members', 'project_members exists');
select has_table('public', 'project_invites', 'project_invites exists');
select has_table('public', 'board_columns', 'board_columns exists');
select has_table('public', 'cards', 'cards exists');
select has_table('public', 'card_events', 'card_events exists');
select has_table('public', 'comments', 'comments exists');
select has_table('public', 'today_items', 'today_items exists');
select has_table('public', 'integrations', 'integrations exists');
select has_table('public', 'webhook_deliveries', 'webhook_deliveries exists');

select is(
  (select count(*) from pg_tables where schemaname = 'public' and not rowsecurity),
  0::bigint,
  'RLS on everywhere'
);

-- Test data: one user with two projects, each with one column ---------------

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'alice@example.com');

-- The signup trigger (added later) creates profiles itself, so tolerate an existing row.
insert into public.profiles (id, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'Alice')
on conflict (id) do nothing;

insert into public.projects (id, name, created_by) values
  ('10000000-0000-0000-0000-000000000001', 'Project A', '00000000-0000-0000-0000-00000000000a'),
  ('10000000-0000-0000-0000-000000000002', 'Project B', '00000000-0000-0000-0000-00000000000a');

insert into public.board_columns (id, project_id, name, slug, category, position) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001',
   'To do', 'to-do', 'todo', 1),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002',
   'To do', 'to-do', 'todo', 1);

-- Cards can't point at another project's column -----------------------------

select throws_ok(
  $$
    insert into public.cards (project_id, column_id, title, position, created_by) values (
      '10000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000002',
      'Wrong column', 1, '00000000-0000-0000-0000-00000000000a'
    )
  $$,
  '23503',
  null,
  'a card cannot sit in another project''s column'
);

-- Updates bump version and updated_at ---------------------------------------

-- now() is fixed for the whole transaction, so start from an old updated_at to see it move.
insert into public.cards (id, project_id, column_id, title, position, created_by, updated_at) values (
  '30000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000001',
  '20000000-0000-0000-0000-000000000001',
  'First card', 1, '00000000-0000-0000-0000-00000000000a', '2000-01-01T00:00:00Z'
);

update public.cards
set title = 'First card, renamed'
where id = '30000000-0000-0000-0000-000000000001';

select is(
  (select version from public.cards where id = '30000000-0000-0000-0000-000000000001'),
  2,
  'updating a card increments version by 1'
);

select cmp_ok(
  (select updated_at from public.cards where id = '30000000-0000-0000-0000-000000000001'),
  '>',
  '2000-01-01T00:00:00Z'::timestamptz,
  'updating a card changes updated_at'
);

select * from finish();
rollback;
