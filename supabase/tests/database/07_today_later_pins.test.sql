-- today_candidates(): cards pinned to a later day are put off, and archived projects are left out.
-- Runs in a transaction that is rolled back.
begin;

select plan(11);

-- Fixtures -------------------------------------------------------------------------------------
-- Ids are unique to this file. A runs the list; B shares the business project.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000007a1', 'a7@example.com'),
  ('00000000-0000-0000-0000-0000000007b1', 'b7@example.com');

update public.profiles set timezone = 'America/Chicago'
where id = '00000000-0000-0000-0000-0000000007a1';

insert into public.projects (id, name, kind, created_by) values
  ('10000000-0000-0000-0000-0000000007a1', 'Biz', 'business', '00000000-0000-0000-0000-0000000007a1'),
  ('10000000-0000-0000-0000-0000000007a2', 'Old', 'business', '00000000-0000-0000-0000-0000000007a1');
insert into public.project_members (project_id, user_id, role) values
  ('10000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a1', 'owner'),
  ('10000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007b1', 'editor'),
  ('10000000-0000-0000-0000-0000000007a2', '00000000-0000-0000-0000-0000000007a1', 'owner');
select public.create_default_columns('10000000-0000-0000-0000-0000000007a1', 'business');
select public.create_default_columns('10000000-0000-0000-0000-0000000007a2', 'business');

-- p_project: null is A's private inbox.
create function pg_temp.add_card(
  p_title text, p_project uuid, p_category public.column_category,
  p_due timestamptz default null, p_start timestamptz default null,
  p_critical boolean default false, p_source public.card_source default 'manual'
) returns void language sql as $$
  insert into public.cards (project_id, column_id, title, position, assignee_id, due_at, start_at,
                            critical, source, created_by)
  select p.id, c.id, p_title, 1000, '00000000-0000-0000-0000-0000000007a1', p_due, p_start,
         p_critical, p_source, '00000000-0000-0000-0000-0000000007a1'
  from public.projects p
  join public.board_columns c on c.project_id = p.id and c.category = p_category
  where case when p_project is null
             then p.is_private_inbox and p.created_by = '00000000-0000-0000-0000-0000000007a1'
             else p.id = p_project end
$$;

create function pg_temp.pin(p_title text, p_day date,
                            p_user uuid default '00000000-0000-0000-0000-0000000007a1')
returns void language sql as $$
  insert into public.today_items (user_id, day, card_id, rank)
  select p_user, p_day, c.id, 1000 from public.cards c
  where c.title = p_title and c.created_by = '00000000-0000-0000-0000-0000000007a1'
$$;

-- One card per rule.
select pg_temp.add_card('due', '10000000-0000-0000-0000-0000000007a1', 'todo',
  p_due => '2027-01-10 18:00+00');
select pg_temp.add_card('overdue', '10000000-0000-0000-0000-0000000007a1', 'todo',
  p_due => '2027-01-01 18:00+00');
select pg_temp.add_card('in progress', '10000000-0000-0000-0000-0000000007a1', 'in_progress');
select pg_temp.add_card('critical', null, 'inbox', p_critical => true);
select pg_temp.add_card('calendar', null, 'todo', p_source => 'gcal',
  p_start => '2027-01-10 18:00+00');
select pg_temp.add_card('archived', '10000000-0000-0000-0000-0000000007a2', 'in_progress');
select pg_temp.add_card('archived and pinned', '10000000-0000-0000-0000-0000000007a2', 'todo');
select pg_temp.pin('archived and pinned', '2027-01-10');
update public.projects set archived_at = now() where id = '10000000-0000-0000-0000-0000000007a2';

create function pg_temp.sign_in() returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-0000000007a1',
                      'role', 'authenticated')::text, true)
$$;

create function pg_temp.titles(p_day date) returns text[] language sql as $$
  select coalesce(array_agg(title order by title), '{}') from public.today_candidates(p_day)
$$;

-- Before any later pin ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.sign_in();
select is(
  pg_temp.titles('2027-01-10'),
  array['calendar', 'critical', 'due', 'in progress', 'overdue'],
  'all five rules match on the day; archived projects are left out, pinned or not'
);
reset role;

-- Someone else's pin on a later day changes nothing for A.
select pg_temp.pin('in progress', '2027-01-11', '00000000-0000-0000-0000-0000000007b1');
set local role authenticated;
select is(
  pg_temp.titles('2027-01-10'),
  array['calendar', 'critical', 'due', 'in progress', 'overdue'],
  'another user''s later pin does not put off my card'
);
reset role;

-- The table owner skips row-level security, so this checks the function's own user filter.
select is(
  pg_temp.titles('2027-01-10'),
  array['calendar', 'critical', 'due', 'in progress', 'overdue'],
  '... even where row-level security would not hide that pin'
);

-- Only the card pinned later is put off; an earlier pin puts nothing off.
select pg_temp.pin('due', '2027-01-09');
select pg_temp.pin('critical', '2027-01-11');
set local role authenticated;
select is(
  pg_temp.titles('2027-01-10'),
  array['calendar', 'due', 'in progress', 'overdue'],
  'a later pin puts off only that card, and an earlier pin none'
);
reset role;
delete from public.today_items where user_id = '00000000-0000-0000-0000-0000000007a1'
  and day in ('2027-01-09', '2027-01-11');

-- After "tomorrow": A's pins are on the 11th --------------------------------------------------------

select pg_temp.pin(t, '2027-01-11')
from unnest(array['due', 'overdue', 'in progress', 'critical', 'calendar']) as t;

set local role authenticated;
select is(
  pg_temp.titles('2027-01-10'), '{}'::text[],
  'cards pinned to a later day are gone from this day'
);
select is(
  pg_temp.titles('2027-01-11'),
  array['calendar', 'critical', 'due', 'in progress', 'overdue'],
  'and they are on the day they were pinned to'
);
select is(
  pg_temp.titles('2027-01-09'), '{}'::text[],
  'an earlier day does not show them either'
);
reset role;

-- A pin for the requested day wins over a later one.
select pg_temp.pin('due', '2027-01-10');
set local role authenticated;
select is(
  pg_temp.titles('2027-01-10'), array['due'],
  'a card pinned to both this day and a later one stays on this day'
);
reset role;

-- Replacing the function kept its safety settings.
select is(
  (select array[prosecdef::text, provolatile::text, array_to_string(proconfig, ',')]
   from pg_proc where oid = 'public.today_candidates(date)'::regprocedure),
  array['false', 's', 'search_path=""'],
  'still security invoker, stable, with an empty search_path'
);
select ok(
  not has_function_privilege('anon', 'public.today_candidates(date)', 'execute'),
  'anon still cannot execute today_candidates'
);
select ok(
  has_function_privilege('authenticated', 'public.today_candidates(date)', 'execute'),
  'authenticated still can'
);

select * from finish();
rollback;
