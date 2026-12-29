-- today_candidates(): each Today rule, day boundaries in the user's timezone, the completed filter,
-- ordering, privacy, and who may execute it. Runs in a transaction that is rolled back.
-- C shares the business project, which A owns, so unassigned cards there are A's (08 covers roles).
begin;

select plan(19);

-- Fixtures -------------------------------------------------------------------------------------
-- A lives in America/Chicago (UTC-6 on the test day); B is a bystander with no membership.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'a@example.com'),
  ('00000000-0000-0000-0000-0000000000b1', 'b@example.com'),
  ('00000000-0000-0000-0000-0000000000c1', 'c@example.com');

update public.profiles set timezone = 'America/Chicago'
where id = '00000000-0000-0000-0000-0000000000a1';

-- A's private inbox comes from the signup trigger; add a business project so in_progress has a column.
insert into public.projects (id, name, kind, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', 'Biz', 'business', '00000000-0000-0000-0000-0000000000a1');
insert into public.project_members (project_id, user_id, role) values
  ('10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1', 'owner'),
  ('10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', 'editor');
select public.create_default_columns('10000000-0000-0000-0000-0000000000a1', 'business');

-- Where a fixture card goes: 'inbox' (needs-review), 'todo' (inbox project), 'biz_todo', 'biz_doing'.
create temporary table spots as
select s.spot, c.project_id, c.id as column_id
from public.board_columns c
join public.projects p on p.id = c.project_id
join (values
  ('inbox', true, 'inbox'), ('todo', true, 'todo'),
  ('biz_todo', false, 'todo'), ('biz_doing', false, 'in_progress')
) as s(spot, is_inbox, category)
  on s.category = c.category::text and p.is_private_inbox = s.is_inbox
where p.created_by = '00000000-0000-0000-0000-0000000000a1';

-- Titles are unique, so tests refer to cards by title.
create function pg_temp.add_card(
  p_title text, p_spot text,
  p_assigned boolean default false, p_due timestamptz default null,
  p_start timestamptz default null, p_critical boolean default false,
  p_source public.card_source default 'manual', p_priority smallint default 0,
  p_completed timestamptz default null
) returns void language sql as $$
  insert into public.cards (project_id, column_id, title, position, assignee_id, due_at, start_at,
                            critical, source, priority, completed_at, created_by)
  select s.project_id, s.column_id, p_title, 1000,
         case when p_assigned then '00000000-0000-0000-0000-0000000000a1'::uuid end,
         p_due, p_start, p_critical, p_source, p_priority, p_completed,
         '00000000-0000-0000-0000-0000000000a1'
  from pg_temp.spots s where s.spot = p_spot
$$;

create function pg_temp.chicago(p_local text) returns timestamptz language sql as $$
  select p_local::timestamp at time zone 'America/Chicago'
$$;

-- Cards that should appear on 2026-12-01 (Chicago).
select pg_temp.add_card('pinned rank 2', 'todo');
select pg_temp.add_card('pinned rank 1 and critical', 'inbox', p_critical => true);
select pg_temp.add_card('pinned done, assigned, past due', 'biz_todo', p_assigned => true,
  p_due => '2026-11-25 12:00+00', p_completed => '2026-12-01 15:00+00');
select pg_temp.add_card('pinned done, in progress', 'biz_doing', p_assigned => true,
  p_completed => '2026-12-01 15:00+00');
select pg_temp.add_card('due late evening', 'biz_todo', p_assigned => true,
  p_due => pg_temp.chicago('2026-12-01 23:30'));
select pg_temp.add_card('overdue', 'biz_todo', p_assigned => true, p_due => '2026-11-20 12:00+00');
select pg_temp.add_card('due but unassigned', 'biz_todo', p_due => '2026-11-20 12:00+00');
select pg_temp.add_card('event today', 'todo', p_source => 'gcal',
  p_start => pg_temp.chicago('2026-12-01 09:00'));
select pg_temp.add_card('critical in inbox', 'inbox', p_critical => true);
select pg_temp.add_card('event and critical', 'inbox', p_critical => true, p_source => 'gcal',
  p_start => pg_temp.chicago('2026-12-01 08:00'));
select pg_temp.add_card('in progress zulu', 'biz_doing', p_assigned => true);
select pg_temp.add_card('in progress alpha', 'biz_doing', p_assigned => true);
select pg_temp.add_card('in progress urgent', 'biz_doing', p_assigned => true, p_priority => 3::smallint);
select pg_temp.add_card('in progress unassigned', 'biz_doing');

-- Cards that should NOT appear.
select pg_temp.add_card('due after midnight', 'biz_todo', p_assigned => true,
  p_due => pg_temp.chicago('2026-12-02 00:30'));
select pg_temp.add_card('event last evening', 'todo', p_source => 'gcal',
  p_start => pg_temp.chicago('2026-11-30 20:00'));
select pg_temp.add_card('event after midnight', 'todo', p_source => 'gcal',
  p_start => pg_temp.chicago('2026-12-02 00:30'));
select pg_temp.add_card('manual card starting today', 'todo',
  p_start => pg_temp.chicago('2026-12-01 10:00'));
select pg_temp.add_card('critical outside inbox column', 'todo', p_critical => true);
select pg_temp.add_card('critical but completed', 'inbox', p_critical => true,
  p_completed => '2026-11-30 12:00+00');
select pg_temp.add_card('matches nothing', 'todo');
select pg_temp.add_card('pinned for another day', 'todo');
select pg_temp.add_card('pinned by someone else', 'todo');

-- Pins: rank orders them; done_at marks the checked-off one.
create function pg_temp.pin(p_user uuid, p_day date, p_title text, p_rank float8,
                            p_done timestamptz default null)
returns void language sql as $$
  insert into public.today_items (user_id, day, card_id, rank, done_at)
  select p_user, p_day, c.id, p_rank, p_done from public.cards c where c.title = p_title
$$;
select pg_temp.pin('00000000-0000-0000-0000-0000000000a1', '2026-12-01', 'pinned rank 2', 2000);
select pg_temp.pin('00000000-0000-0000-0000-0000000000a1', '2026-12-01',
  'pinned rank 1 and critical', 1000);
select pg_temp.pin('00000000-0000-0000-0000-0000000000a1', '2026-12-01',
  'pinned done, assigned, past due', 3000, '2026-12-01 16:00+00');
select pg_temp.pin('00000000-0000-0000-0000-0000000000a1', '2026-12-01',
  'pinned done, in progress', 4000, '2026-12-01 16:00+00');
select pg_temp.pin('00000000-0000-0000-0000-0000000000a1', '2026-12-02', 'pinned for another day', 1);
select pg_temp.pin('00000000-0000-0000-0000-0000000000b1', '2026-12-01', 'pinned by someone else', 1);

-- Structure and privileges ---------------------------------------------------------------------

select is(
  (select prosecdef from pg_proc where oid = 'public.today_candidates(date)'::regprocedure),
  false,
  'today_candidates is security invoker'
);
select ok(
  not has_function_privilege('anon', 'public.today_candidates(date)', 'execute'),
  'anon cannot execute today_candidates'
);
select ok(
  has_function_privilege('authenticated', 'public.today_candidates(date)', 'execute'),
  'authenticated can execute today_candidates'
);

set local role anon;
select throws_ok(
  $$ select * from public.today_candidates('2026-12-01') $$,
  '42501', null, 'calling today_candidates as anon is denied'
);
reset role;

-- As A ---------------------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);

-- Pinned rows first by rank, then unranked: critical, then earliest due/start, then priority, title.
select results_eq(
  $$ select title, reasons from public.today_candidates('2026-12-01') $$,
  $$ values
    ('pinned rank 1 and critical', array['critical', 'pinned']),
    ('pinned rank 2', array['pinned']),
    ('pinned done, assigned, past due', array['pinned']),
    ('pinned done, in progress', array['pinned']),
    ('event and critical', array['critical', 'event']),
    ('critical in inbox', array['critical']),
    ('due but unassigned', array['due']),
    ('overdue', array['due']),
    ('event today', array['event']),
    ('due late evening', array['due']),
    ('in progress urgent', array['in_progress']),
    ('in progress alpha', array['in_progress']),
    ('in progress unassigned', array['in_progress']),
    ('in progress zulu', array['in_progress'])
  $$,
  'returns exactly the matching cards, with their reasons, in display order'
);

select is(
  (select count(*) from public.today_candidates('2026-12-01') where title = 'due late evening'),
  1::bigint,
  'a card due at 23:30 Chicago time is on that day'
);
select is(
  (select count(*) from public.today_candidates('2026-12-01') where title = 'due after midnight'),
  0::bigint,
  'a card due at 00:30 Chicago time the next day is not'
);
select is(
  (select count(*) from public.today_candidates('2026-12-01') where title = 'event last evening'),
  0::bigint,
  'an event at 20:00 Chicago time the evening before is not (it is already Dec 1 in UTC)'
);
select is(
  (select count(*) from public.today_candidates('2026-12-01') where title = 'event after midnight'),
  0::bigint,
  'an event at 00:30 Chicago time the next day is not'
);

select results_eq(
  $$ select rank, done_at from public.today_candidates('2026-12-01')
     where title = 'pinned done, assigned, past due' $$,
  $$ values (3000::float8, '2026-12-01 16:00+00'::timestamptz) $$,
  'a completed card pinned for the day is included with its rank and done_at'
);
select is(
  (select count(*) from public.today_candidates('2026-12-01') where title = 'critical but completed'),
  0::bigint,
  'a completed card that is not pinned is excluded even if it matches a rule'
);
select results_eq(
  $$ select rank, done_at from public.today_candidates('2026-12-01') where title = 'overdue' $$,
  $$ values (null::float8, null::timestamptz) $$,
  'rank and done_at are null for a card that is not pinned'
);
select results_eq(
  $$ select project_name, column_category::text, due_at, critical, priority::int, source::text
     from public.today_candidates('2026-12-01') where title = 'in progress urgent' $$,
  $$ values ('Biz', 'in_progress', null::timestamptz, false, 3, 'manual') $$,
  'project and card fields are returned alongside the reasons'
);

select ok(
  exists (select 1 from public.today_candidates('2026-12-02') where title = 'pinned for another day')
  and exists (select 1 from public.today_candidates('2026-12-02') where title = 'due after midnight'),
  'the next day gets its own pin and the card that is due after midnight Chicago time'
);

-- p_day = null means "today" in A's timezone. Move A to a zone whose local date always differs
-- from the UTC date (so current_date / now()::date would be wrong), then pin a card to local today.
reset role;
update public.profiles
set timezone = case when extract(hour from now() at time zone 'UTC') < 12
                    then 'Etc/GMT+12' else 'Pacific/Kiritimati' end
where id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.pin('00000000-0000-0000-0000-0000000000a1',
  (now() at time zone (select timezone from public.profiles
                      where id = '00000000-0000-0000-0000-0000000000a1'))::date,
  'matches nothing', 1);
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);

select ok(
  exists (select 1 from public.today_candidates() where title = 'matches nothing'),
  'without p_day the day defaults to today in the user''s timezone'
);
select ok(
  not exists (select 1 from public.today_candidates('2026-12-01') where title = 'matches nothing'),
  'a pin for today does not leak into another day'
);

reset role;

-- As B: sees none of A's cards ---------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-0000000000b1', 'role', 'authenticated')::text, true);

select is(
  (select count(*) from public.today_candidates('2026-12-01')), 0::bigint,
  'B (no membership) gets none of A''s cards, even one B pinned'
);
select is(
  (select count(*) from public.today_candidates()), 0::bigint,
  'B gets none of A''s cards for today either'
);

reset role;

-- No JWT: no user, no rows ---------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '', true);
select is(
  (select count(*) from public.today_candidates('2026-12-01')), 0::bigint,
  'with no signed-in user the function returns nothing'
);
reset role;

select * from finish();
rollback;
