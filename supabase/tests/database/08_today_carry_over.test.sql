-- today_candidates(): unassigned cards where you are the only member, unfinished pins carrying
-- over, and the returned version. week_progress(): this week's done and open cards per project.
-- Runs in a transaction that is rolled back.
begin;

select plan(20);

-- Fixtures -------------------------------------------------------------------------------------
-- Ids are unique to this file. A has a project alone and one shared with B.
-- 2027-01-13 is a Wednesday; its week runs from Monday the 11th to Sunday the 17th, Chicago time.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000008a1', 'a8@example.com'),
  ('00000000-0000-0000-0000-0000000008b1', 'b8@example.com');

update public.profiles set timezone = 'America/Chicago'
where id in ('00000000-0000-0000-0000-0000000008a1', '00000000-0000-0000-0000-0000000008b1');

insert into public.projects (id, name, kind, color, created_by) values
  ('10000000-0000-0000-0000-0000000008a1', 'Alone', 'business', '#111111',
   '00000000-0000-0000-0000-0000000008a1'),
  ('10000000-0000-0000-0000-0000000008a2', 'Shared', 'business', '#222222',
   '00000000-0000-0000-0000-0000000008a1'),
  ('10000000-0000-0000-0000-0000000008a3', 'Quiet', 'business', '#333333',
   '00000000-0000-0000-0000-0000000008a1'),
  ('10000000-0000-0000-0000-0000000008a4', 'Shelved', 'business', '#444444',
   '00000000-0000-0000-0000-0000000008a1');
insert into public.project_members (project_id, user_id, role)
select p.id, '00000000-0000-0000-0000-0000000008a1', 'owner'
from public.projects p where p.id::text like '10000000-0000-0000-0000-0000000008%';
insert into public.project_members (project_id, user_id, role) values
  ('10000000-0000-0000-0000-0000000008a2', '00000000-0000-0000-0000-0000000008b1', 'editor');
select public.create_default_columns(p.id, 'business')
from public.projects p where p.id::text like '10000000-0000-0000-0000-0000000008%';

create function pg_temp.add_card(
  p_title text, p_project text, p_category public.column_category,
  p_due text default null, p_assignee text default null, p_completed text default null
) returns void language sql as $$
  insert into public.cards (project_id, column_id, title, position, assignee_id, due_at,
                            completed_at, created_by)
  select c.project_id, c.id, p_title, 1000,
         ('00000000-0000-0000-0000-0000000008' || p_assignee)::uuid,
         p_due::timestamp at time zone 'America/Chicago',
         p_completed::timestamp at time zone 'America/Chicago',
         '00000000-0000-0000-0000-0000000008a1'
  from public.board_columns c
  where c.project_id = ('10000000-0000-0000-0000-0000000008' || p_project)::uuid
    and c.category = p_category
$$;

create function pg_temp.pin(p_title text, p_day date, p_done boolean default false,
                            p_user text default 'a1')
returns void language sql as $$
  insert into public.today_items (user_id, day, card_id, rank, done_at)
  select ('00000000-0000-0000-0000-0000000008' || p_user)::uuid, p_day, c.id, 1000,
         case when p_done then now() end
  from public.cards c
  where c.title = p_title and c.created_by = '00000000-0000-0000-0000-0000000008a1'
$$;

create function pg_temp.sign_in(p_user text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-0000000008' || p_user,
                      'role', 'authenticated')::text, true)
$$;

create function pg_temp.titles(p_day date) returns text[] language sql as $$
  select coalesce(array_agg(title order by title), '{}') from public.today_candidates(p_day)
$$;

select pg_temp.add_card('alone due', 'a1', 'todo', p_due => '2027-01-13 12:00');
select pg_temp.add_card('alone doing', 'a1', 'in_progress');
select pg_temp.add_card('alone assigned', 'a1', 'todo', p_due => '2027-01-13 12:00',
  p_assignee => 'a1');
select pg_temp.add_card('shared unassigned due', 'a2', 'todo', p_due => '2027-01-13 12:00');
select pg_temp.add_card('shared unassigned doing', 'a2', 'in_progress');
select pg_temp.add_card('shared for b', 'a2', 'todo', p_due => '2027-01-13 12:00',
  p_assignee => 'b1');

-- Unassigned cards -------------------------------------------------------------------------------

set local role authenticated;
select pg_temp.sign_in('a1');
select is(
  pg_temp.titles('2027-01-13'),
  array['alone assigned', 'alone doing', 'alone due'],
  'unassigned cards count as mine only where I am the only member'
);
select pg_temp.sign_in('b1');
select is(
  pg_temp.titles('2027-01-13'), array['shared for b'],
  'another member gets neither my cards nor the shared unassigned ones'
);
reset role;

-- The table owner skips row-level security, so this checks the function's own membership filter.
select pg_temp.sign_in('b1');
select is(
  pg_temp.titles('2027-01-13'), array['shared for b'],
  'being alone in a project is about membership, not about what row-level security shows'
);

-- Carry-over -------------------------------------------------------------------------------------

select pg_temp.add_card('left over', 'a2', 'todo');
select pg_temp.add_card('finished that day', 'a2', 'todo');
select pg_temp.add_card('completed since', 'a2', 'done', p_completed => '2027-01-12 12:00');
select pg_temp.add_card('pinned again today', 'a2', 'todo');
select pg_temp.add_card('put off', 'a2', 'todo');
select pg_temp.add_card('b left over', 'a2', 'todo');
select pg_temp.pin('left over', '2027-01-08');
select pg_temp.pin('left over', '2027-01-11');
select pg_temp.pin('finished that day', '2027-01-11', p_done => true);
select pg_temp.pin('completed since', '2027-01-11');
select pg_temp.pin('pinned again today', '2027-01-11');
select pg_temp.pin('pinned again today', '2027-01-13');
select pg_temp.pin('put off', '2027-01-11');
select pg_temp.pin('put off', '2027-01-14');
select pg_temp.pin('b left over', '2027-01-11', p_user => 'b1');

set local role authenticated;
select pg_temp.sign_in('a1');
select results_eq(
  $$ select title, reasons, rank, done_at from public.today_candidates('2027-01-13')
     where title in ('left over', 'finished that day', 'completed since', 'pinned again today',
                     'put off', 'b left over')
     order by title $$,
  $$ values
    ('left over', array['carried_over'], null::float8, null::timestamptz),
    ('pinned again today', array['pinned'], 1000::float8, null::timestamptz)
  $$,
  'an unfinished pin carries over without a rank, unless finished, completed or pinned later'
);
select is(
  (select array_agg(title order by title) from public.today_candidates('2027-01-15')
   where title in ('left over', 'pinned again today', 'put off')),
  array['left over', 'pinned again today', 'put off'],
  'it stays on every later day, and a later pin carries over in turn'
);
select ok(
  not exists (select 1 from public.today_candidates('2027-01-07') where title = 'left over'),
  'nothing carries backwards'
);
select pg_temp.sign_in('b1');
select is(
  pg_temp.titles('2027-01-13'), array['b left over', 'shared for b'],
  'carry-over is personal'
);
reset role;

update public.projects set archived_at = now() where id = '10000000-0000-0000-0000-0000000008a2';
set local role authenticated;
select pg_temp.sign_in('a1');
select ok(
  not exists (select 1 from public.today_candidates('2027-01-13') where title = 'left over'),
  'a carried card of an archived project is left out'
);
reset role;
update public.projects set archived_at = null where id = '10000000-0000-0000-0000-0000000008a2';

-- Calendar events ----------------------------------------------------------------------------

create function pg_temp.add_event(
  p_title text, p_start text default null, p_source public.card_source default 'gcal',
  p_category public.column_category default 'todo', p_due text default null
) returns void language sql as $$
  select pg_temp.add_card(p_title, 'a1', p_category, p_due => p_due);
  update public.cards
  set source = p_source, start_at = p_start::timestamp at time zone 'America/Chicago'
  where title = p_title and created_by = '00000000-0000-0000-0000-0000000008a1';
  select pg_temp.pin(p_title, '2027-01-11');
$$;

select pg_temp.add_event('event past', '2027-01-11 10:00');
-- Already the 13th in UTC, still the 12th where the user is.
select pg_temp.add_event('event last night', '2027-01-12 23:59');
select pg_temp.add_event('event at midnight', '2027-01-13 00:00');
select pg_temp.add_event('event ahead', '2027-01-20 10:00');
select pg_temp.add_event('event untimed');
select pg_temp.add_event('not an event', '2027-01-11 10:00', p_source => 'manual');
select pg_temp.add_event('event past but due', '2027-01-11 10:00', p_due => '2027-01-11 10:00');
select pg_temp.add_event('event past but doing', '2027-01-11 10:00', p_category => 'in_progress');
select pg_temp.add_event('event past pinned today', '2027-01-11 10:00');
select pg_temp.pin('event past pinned today', '2027-01-13');

set local role authenticated;
select pg_temp.sign_in('a1');
select results_eq(
  $$ select title, reasons from public.today_candidates('2027-01-13')
     where title like '%event%' order by title $$,
  $$ values
    ('event ahead', array['carried_over']),
    ('event at midnight', array['carried_over']),
    ('event past but doing', array['in_progress']),
    ('event past but due', array['due']),
    ('event past pinned today', array['pinned']),
    ('event untimed', array['carried_over']),
    ('not an event', array['carried_over'])
  $$,
  'a calendar event that started before the day is not carried over, unless something else does'
);
reset role;

-- Version ------------------------------------------------------------------------------------

update public.cards set title = 'alone due' where title = 'alone due';
set local role authenticated;
select is(
  (select version from public.today_candidates('2027-01-13') where title = 'alone due'), 2,
  'the card''s current version is returned'
);
reset role;

-- Week progress ------------------------------------------------------------------------------

delete from public.cards where project_id::text like '10000000-0000-0000-0000-0000000008%';

-- Alone: done on Monday 00:00 and Sunday 23:59 count; either side of the week does not.
select pg_temp.add_card('done monday', 'a1', 'done', p_completed => '2027-01-11 00:00',
  p_due => '2027-01-12 12:00');
select pg_temp.add_card('done sunday', 'a1', 'done', p_completed => '2027-01-17 23:59');
select pg_temp.add_card('done last week', 'a1', 'done', p_completed => '2027-01-10 23:59');
select pg_temp.add_card('done next week', 'a1', 'done', p_completed => '2027-01-18 00:00');
-- Open: overdue, due by Sunday night, or in progress whatever its date.
select pg_temp.add_card('open overdue', 'a1', 'todo', p_due => '2027-01-01 12:00');
select pg_temp.add_card('open sunday', 'a1', 'todo', p_due => '2027-01-17 23:59');
select pg_temp.add_card('open doing', 'a1', 'in_progress', p_due => '2027-03-01 12:00');
select pg_temp.add_card('open next week', 'a1', 'todo', p_due => '2027-01-18 00:00');
select pg_temp.add_card('open someday', 'a1', 'todo');
-- Shared counts every member's cards. Quiet has nothing to show. Shelved is archived.
select pg_temp.add_card('b due', 'a2', 'todo', p_due => '2027-01-14 12:00', p_assignee => 'b1');
select pg_temp.add_card('quiet someday', 'a3', 'todo');
select pg_temp.add_card('shelved doing', 'a4', 'in_progress');
update public.projects set archived_at = now() where id = '10000000-0000-0000-0000-0000000008a4';

set local role authenticated;
select pg_temp.sign_in('a1');
select results_eq(
  $$ select project_id, name, color, done, open from public.week_progress('2027-01-13') $$,
  $$ values
    ('10000000-0000-0000-0000-0000000008a1'::uuid, 'Alone', '#111111', 2, 3),
    ('10000000-0000-0000-0000-0000000008a2'::uuid, 'Shared', '#222222', 0, 1)
  $$,
  'the week runs Monday to Sunday in the user''s timezone, over projects with something to show'
);
select results_eq(
  $$ select name, done, open from public.week_progress('2027-01-11') $$,
  $$ select name, done, open from public.week_progress('2027-01-17') $$,
  'Monday and Sunday belong to the same week'
);
select pg_temp.sign_in('b1');
select results_eq(
  $$ select name, done, open from public.week_progress('2027-01-13') $$,
  $$ values ('Shared', 0, 1) $$,
  'only the caller''s projects'
);
reset role;
select results_eq(
  $$ select name, done, open from public.week_progress('2027-01-13') $$,
  $$ values ('Shared', 0, 1) $$,
  '... even where row-level security would not hide the others'
);

-- Privileges and safety settings -----------------------------------------------------------------

select is(
  (select array_agg(p.proname || ' ' || p.prosecdef || ' ' || p.provolatile::text || ' '
                    || array_to_string(p.proconfig, ',') order by p.proname)
   from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('today_candidates', 'week_progress')),
  array['today_candidates false s search_path=""', 'week_progress false s search_path=""'],
  'both are security invoker, stable, with an empty search_path'
);
select ok(
  not has_function_privilege('anon', 'public.today_candidates(date)', 'execute'),
  'anon cannot execute the recreated today_candidates'
);
select ok(
  has_function_privilege('authenticated', 'public.today_candidates(date)', 'execute'),
  'authenticated can'
);
select ok(
  not has_function_privilege('anon', 'public.week_progress(date)', 'execute'),
  'anon cannot execute week_progress'
);
select ok(
  has_function_privilege('authenticated', 'public.week_progress(date)', 'execute'),
  'authenticated can'
);
select ok(
  not exists (
    select 1
    from pg_proc p, aclexplode(p.proacl) a
    where p.oid in ('public.today_candidates(date)'::regprocedure,
                    'public.week_progress(date)'::regprocedure)
      and a.grantee = 0
  ),
  'neither is executable by PUBLIC'
);

select * from finish();
rollback;
