-- Provisioning helper and backfill: the trigger and the backfill create the same defaults, and re-runs add nothing.
-- Runs in a transaction that is rolled back, so the test data never persists.
begin;

select plan(14);

-- Trigger path --------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data) values (
  '00000000-0000-0000-0000-0000000000a1',
  'trigger.user@example.com',
  '{"avatar_url": "https://example.com/t.png"}'
);

select is(
  (select display_name from public.profiles where id = '00000000-0000-0000-0000-0000000000a1'),
  'trigger.user',
  'the trigger still creates a profile with the email-prefix fallback'
);

select results_eq(
  $$
    select p.name, m.user_id::text, m.role::text,
           (select count(*) from public.board_columns c where c.project_id = p.id)
    from public.projects p
    join public.project_members m on m.project_id = p.id
    where p.created_by = '00000000-0000-0000-0000-0000000000a1' and p.is_private_inbox
  $$,
  $$ values ('Life Inbox', '00000000-0000-0000-0000-0000000000a1', 'owner', 4::bigint) $$,
  'the trigger still creates the inbox, owner membership and 4 columns'
);

-- Backfill path: drop the profile (its trigger removes the inbox) to look like a pre-trigger user.
insert into auth.users (id, email, raw_user_meta_data) values (
  '00000000-0000-0000-0000-0000000000a2',
  'late.user@example.com',
  '{"full_name": "Late User", "avatar_url": "https://example.com/l.png"}'
);
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000a2';

select is(
  (select count(*) from public.projects where created_by = '00000000-0000-0000-0000-0000000000a2'),
  0::bigint,
  'setup: the profile-less user has no inbox'
);

select cmp_ok(
  public.backfill_user_defaults(), '>=', 1,
  'the first backfill provisions at least the profile-less user'
);

select results_eq(
  $$ select display_name, avatar_url from public.profiles where id = '00000000-0000-0000-0000-0000000000a2' $$,
  $$ values ('Late User', 'https://example.com/l.png') $$,
  'the backfilled profile uses the same display name and avatar rules'
);

select results_eq(
  $$
    select p.name, m.user_id::text, m.role::text,
           (select count(*) from public.board_columns c where c.project_id = p.id)
    from public.projects p
    join public.project_members m on m.project_id = p.id
    where p.created_by = '00000000-0000-0000-0000-0000000000a2' and p.is_private_inbox
  $$,
  $$ values ('Life Inbox', '00000000-0000-0000-0000-0000000000a2', 'owner', 4::bigint) $$,
  'the backfilled user gets the inbox, owner membership and 4 columns'
);

-- Idempotency ---------------------------------------------------------------

select is(public.backfill_user_defaults(), 0, 'a second backfill provisions nobody');

select is(
  (select count(*) from public.projects
   where created_by in ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2')
     and is_private_inbox),
  2::bigint,
  'no duplicate inboxes after re-running'
);

-- Privileges ----------------------------------------------------------------

select ok(
  not has_function_privilege('anon', 'public.provision_user(uuid, text, jsonb)', 'execute'),
  'anon cannot execute provision_user'
);
select ok(
  not has_function_privilege('authenticated', 'public.provision_user(uuid, text, jsonb)', 'execute'),
  'authenticated cannot execute provision_user'
);
select ok(
  not has_function_privilege('anon', 'public.backfill_user_defaults()', 'execute'),
  'anon cannot execute backfill_user_defaults'
);
select ok(
  not has_function_privilege('authenticated', 'public.backfill_user_defaults()', 'execute'),
  'authenticated cannot execute backfill_user_defaults'
);

set local role authenticated;

select throws_ok(
  $$ select public.backfill_user_defaults() $$,
  '42501',
  null,
  'calling backfill_user_defaults as authenticated is denied'
);

reset role;

select throws_ok(
  $$ select public.provision_user('00000000-0000-0000-0000-0000000000a1', 'x@example.com', '{}') $$,
  '23505',
  null,
  'provisioning an existing user fails instead of duplicating (callers must check for a profile)'
);

select * from finish();
rollback;
