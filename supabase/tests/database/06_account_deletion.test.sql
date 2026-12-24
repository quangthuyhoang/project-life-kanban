-- Account deletion (#37): authorship becomes null, projects with no other members are deleted, and sole
-- owners of shared projects are blocked.
-- Runs in a transaction that is rolled back, so the test data never persists.
begin;

select plan(13);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'leaver@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'stayer@example.com');

-- A shared project the leaver created, with the stayer as editor.
insert into public.projects (id, name, created_by) values
  ('00000000-0000-0000-0000-0000000000e1', 'Family', '00000000-0000-0000-0000-0000000000d1');
insert into public.project_members (project_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', 'owner'),
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d2', 'editor');
select public.create_default_columns('00000000-0000-0000-0000-0000000000e1', 'family');

-- A solo project: the leaver is its only member.
insert into public.projects (id, name, created_by) values
  ('00000000-0000-0000-0000-0000000000e2', 'Side business', '00000000-0000-0000-0000-0000000000d1');
insert into public.project_members (project_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d1', 'owner');
select public.create_default_columns('00000000-0000-0000-0000-0000000000e2', 'business');
insert into public.cards (id, project_id, column_id, title, position, created_by)
select '00000000-0000-0000-0000-0000000000f2', c.project_id, c.id, 'Order samples', 1000,
       '00000000-0000-0000-0000-0000000000d1'
from public.board_columns c
where c.project_id = '00000000-0000-0000-0000-0000000000e2' and c.slug = 'to-do';

select throws_ok(
  $$ delete from auth.users where id = '00000000-0000-0000-0000-0000000000d1' $$,
  '23001',
  'user is the only owner of shared projects',
  'the sole owner of a shared project cannot be deleted'
);

select is(
  (select count(*) from public.cards where project_id = '00000000-0000-0000-0000-0000000000e2'),
  1::bigint,
  'a blocked deletion leaves the solo project and its cards untouched'
);

-- Transfer ownership to the stayer: now the leaver is free to go.
update public.project_members set role = 'owner'
where project_id = '00000000-0000-0000-0000-0000000000e1'
  and user_id = '00000000-0000-0000-0000-0000000000d2';

-- Content the leaver authored in the shared project.
insert into public.cards (id, project_id, column_id, title, position, created_by)
select '00000000-0000-0000-0000-0000000000f1', c.project_id, c.id, 'Buy milk', 1000,
       '00000000-0000-0000-0000-0000000000d1'
from public.board_columns c
where c.project_id = '00000000-0000-0000-0000-0000000000e1' and c.slug = 'to-do';

insert into public.comments (project_id, card_id, author_type, author_id, body) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1',
   'user', '00000000-0000-0000-0000-0000000000d1', 'Oat milk please');

insert into public.card_events (card_id, project_id, actor_id, origin, kind) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e1',
   '00000000-0000-0000-0000-0000000000d1', 'user', 'created');

insert into public.project_invites (project_id, role, token_hash, expires_at, created_by) values
  ('00000000-0000-0000-0000-0000000000e1', 'viewer', 'hash-1', now() + interval '1 day',
   '00000000-0000-0000-0000-0000000000d1');

select lives_ok(
  $$ delete from auth.users where id = '00000000-0000-0000-0000-0000000000d1' $$,
  'a user can be deleted once another owner exists'
);

select is(
  (select count(*) from public.projects where id = '00000000-0000-0000-0000-0000000000e2'),
  0::bigint,
  'a project with no other members is deleted with the account'
);

select is(
  (select count(*) from public.cards where id = '00000000-0000-0000-0000-0000000000f2'),
  0::bigint,
  'the cards in the solo project are deleted too'
);

select is(
  (select count(*) from public.projects where id = '00000000-0000-0000-0000-0000000000e1'),
  1::bigint,
  'the shared project survives, with a null creator'
);

select is(
  (select created_by from public.projects where id = '00000000-0000-0000-0000-0000000000e1'),
  null,
  'the project creator is cleared'
);

select is(
  (select created_by from public.cards where id = '00000000-0000-0000-0000-0000000000f1'),
  null,
  'the card stays with a null creator'
);

select is(
  (select author_id from public.comments where card_id = '00000000-0000-0000-0000-0000000000f1'),
  null,
  'the comment stays with a null author'
);

select is(
  (select actor_id from public.card_events where card_id = '00000000-0000-0000-0000-0000000000f1'),
  null,
  'the activity entry stays with a null actor'
);

select is(
  (select count(*) from public.project_invites where token_hash = 'hash-1'),
  0::bigint,
  'invites created by the deleted user are removed'
);

select ok(
  not has_function_privilege('authenticated', 'public.settle_projects_before_user_delete()', 'execute'),
  'authenticated cannot execute settle_projects_before_user_delete'
);

select is(
  (select count(*) from public.projects where is_private_inbox
     and id not in (select project_id from public.project_members)),
  0::bigint,
  'no orphaned inbox is left behind'
);

select * from finish();
rollback;
