-- today_candidates(): unassigned cards count as yours where you are the only member, unfinished
-- pins carry over to later days (but not a calendar event that has happened), and each card's
-- version is returned (done and tomorrow send it).
-- week_progress(): per project, this week's completed cards against those still open.
-- A changed result type needs a drop, which also drops the grants: they are made again below.

drop function public.today_candidates(date);

create function public.today_candidates(p_day date default null)
returns table (
  card_id uuid,
  project_id uuid,
  project_name text,
  title text,
  column_id uuid,
  column_category public.column_category,
  due_at timestamptz,
  start_at timestamptz,
  critical boolean,
  priority smallint,
  source public.card_source,
  rank double precision,
  done_at timestamptz,
  reasons text[],
  version integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  with
  -- U's calendar day D and its [day_start, day_end) bounds in U's own timezone.
  -- day_end is computed from D + 1 (not day_start + 24h) so it stays right on DST-change days.
  day as (
    select
      u.uid,
      d.day as d,
      d.day::timestamp at time zone u.tz as day_start,
      (d.day + 1)::timestamp at time zone u.tz as day_end
    from (
      select (select auth.uid()) as uid, pr.timezone as tz
      from public.profiles pr
      where pr.id = (select auth.uid())
    ) u
    cross join lateral (
      select coalesce(p_day, (now() at time zone u.tz)::date) as day
    ) d
  ),

  -- U's pins for D (rank and done_at come from here).
  pinned as (
    select ti.card_id, 'pinned' as reason
    from public.today_items ti
    join day on ti.user_id = day.uid and ti.day = day.d
  ),

  -- Projects where U is the only member: a card there with no assignee can only be U's.
  solo as (
    select m.project_id
    from public.project_members m
    join day on m.user_id = day.uid
    where not exists (
      select 1
      from public.project_members other
      where other.project_id = m.project_id and other.user_id <> day.uid
    )
  ),

  -- U's cards: assigned to U, or unassigned in a project that is U's alone.
  mine as (
    select c.id, c.column_id, c.due_at, c.completed_at
    from public.cards c
    join day on c.assignee_id = day.uid
      or (c.assignee_id is null and c.project_id in (select s.project_id from solo s))
  ),

  -- U's, still open, and due before the end of D (overdue cards included).
  due as (
    select c.id as card_id, 'due' as reason
    from mine c
    join day on c.due_at < day.day_end
    where c.completed_at is null
  ),

  -- Pinned on an earlier day and left unfinished, unless U has pinned it again for D or later.
  -- A calendar event that started before D has happened, so there is nothing left to carry.
  carried as (
    select ti.card_id, 'carried_over' as reason
    from public.today_items ti
    join day on ti.user_id = day.uid and ti.day < day.d
    join public.cards c on c.id = ti.card_id
    where ti.done_at is null
      and c.completed_at is null
      and (c.source <> 'gcal' or c.start_at is null or c.start_at >= day.day_start)
      and not exists (
        select 1
        from public.today_items later
        where later.user_id = day.uid and later.card_id = ti.card_id and later.day >= day.d
      )
  ),

  -- Calendar events starting on D in U's private inbox.
  event as (
    select c.id as card_id, 'event' as reason
    from public.cards c
    join public.projects p on p.id = c.project_id
    join day on p.created_by = day.uid
    where c.source = 'gcal'
      and p.is_private_inbox
      and c.start_at >= day.day_start
      and c.start_at < day.day_end
  ),

  -- Critical cards waiting in the inbox column of U's private inbox.
  critical as (
    select c.id as card_id, 'critical' as reason
    from public.cards c
    join public.projects p on p.id = c.project_id
    join public.board_columns bc on bc.id = c.column_id
    join day on p.created_by = day.uid
    where c.critical
      and p.is_private_inbox
      and bc.category = 'inbox'
  ),

  -- U's open cards that are being worked on.
  in_progress as (
    select c.id as card_id, 'in_progress' as reason
    from mine c
    join public.board_columns bc on bc.id = c.column_id
    where bc.category = 'in_progress'
      and c.completed_at is null
  ),

  matched as (
    select card_id, reason from pinned
    union all select card_id, reason from carried
    union all select card_id, reason from due
    union all select card_id, reason from event
    union all select card_id, reason from critical
    union all select card_id, reason from in_progress
  ),

  candidates as (
    select m.card_id, array_agg(distinct m.reason order by m.reason) as reasons
    from matched m
    group by m.card_id
  )

  select
    c.id,
    c.project_id,
    p.name,
    c.title,
    c.column_id,
    bc.category,
    c.due_at,
    c.start_at,
    c.critical,
    c.priority,
    c.source,
    ti.rank,
    ti.done_at,
    cand.reasons,
    c.version
  from candidates cand
  join public.cards c on c.id = cand.card_id
  join public.projects p on p.id = c.project_id
  join public.board_columns bc on bc.id = c.column_id
  cross join day
  left join public.today_items ti
    on ti.card_id = c.id and ti.user_id = day.uid and ti.day = day.d
  -- Completed cards drop out unless U pinned them for D (shown checked off).
  where (c.completed_at is null or ti.card_id is not null)
    and p.archived_at is null
    -- A pin on a later day puts the card off until then, unless U also pinned it for D.
    and (
      ti.card_id is not null
      or not exists (
        select 1
        from public.today_items later
        where later.user_id = day.uid and later.card_id = c.id and later.day > day.d
      )
    )
  order by
    ti.rank asc nulls last,
    c.critical desc,
    coalesce(c.due_at, c.start_at) asc nulls last,
    c.priority desc,
    c.title asc
$$;

-- Default privileges in public grant execute to anon and authenticated, so revoke explicitly.
revoke execute on function public.today_candidates(date) from public, anon;
grant execute on function public.today_candidates(date) to authenticated;

-- For each of the caller's projects, the week (Monday to Sunday in the caller's timezone) holding
-- p_day, by default today: cards completed in it, and open cards due by its end or in progress.
-- Every member's cards count; projects with neither are left out.
create function public.week_progress(p_day date default null)
returns table (
  project_id uuid,
  name text,
  color text,
  done integer,
  open integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  with
  week as (
    select
      u.uid,
      w.monday::timestamp at time zone u.tz as week_start,
      (w.monday + 7)::timestamp at time zone u.tz as week_end
    from (
      select (select auth.uid()) as uid, pr.timezone as tz
      from public.profiles pr
      where pr.id = (select auth.uid())
    ) u
    cross join lateral (
      select date_trunc(
        'week', coalesce(p_day, (now() at time zone u.tz)::date)::timestamp
      )::date as monday
    ) w
  ),

  counted as (
    select
      c.project_id,
      count(*) filter (
        where c.completed_at >= week.week_start and c.completed_at < week.week_end
      )::integer as done,
      count(*) filter (
        where c.completed_at is null
          and (c.due_at < week.week_end or bc.category = 'in_progress')
      )::integer as open
    from week
    join public.project_members m on m.user_id = week.uid
    join public.cards c on c.project_id = m.project_id
    join public.board_columns bc on bc.id = c.column_id
    group by c.project_id
  )

  select p.id, p.name, p.color, counted.done, counted.open
  from counted
  join public.projects p on p.id = counted.project_id
  where p.archived_at is null
    and counted.done + counted.open > 0
  order by p.name, p.id
$$;

revoke execute on function public.week_progress(date) from public, anon;
grant execute on function public.week_progress(date) to authenticated;
