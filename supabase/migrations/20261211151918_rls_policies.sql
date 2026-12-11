-- Read-only access for the web app: write privileges revoked, membership helpers, SELECT policies, Realtime.
-- All writes go through the FastAPI service on a privileged connection (ARCHITECTURE.md §2, §7).

-- ---------------------------------------------------------------------------
-- 1. Lock down writes for client roles
-- ---------------------------------------------------------------------------

revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;

-- Supabase grants full access to new tables by default; undo that for tables added later.
alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate on tables from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Helper functions
-- ---------------------------------------------------------------------------

-- Only for "at least viewer" / "owner" checks. Editor vs. approver is not a strict ladder,
-- so those rules live in the API, not in SQL.
create function public.role_rank(r public.member_role)
returns int
language sql
immutable
set search_path = ''
as $$
  select case r
    when 'viewer' then 1
    when 'approver' then 2
    when 'editor' then 3
    when 'owner' then 4
  end;
$$;

-- Used only inside the security definer helpers below, which run as the function owner, so
-- clients never need to execute it. Policies call is_member, never role_rank directly.
revoke execute on function public.role_rank(public.member_role) from public, anon, authenticated;

-- security definer lets the helpers read project_members without that table's own policy
-- recursing into them; the caller can only learn about their own memberships.
create function public.is_member(
  p_project_id uuid,
  p_min_role public.member_role default 'viewer'
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_members m
    where m.project_id = p_project_id
      and m.user_id = (select auth.uid())
      and public.role_rank(m.role) >= public.role_rank(p_min_role)
  );
$$;

create function public.shares_project_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_members mine
    join public.project_members theirs on theirs.project_id = mine.project_id
    where mine.user_id = (select auth.uid())
      and theirs.user_id = p_user_id
  );
$$;

revoke execute on function
  public.is_member(uuid, public.member_role),
  public.shares_project_with(uuid)
from public, anon;
grant execute on function
  public.is_member(uuid, public.member_role),
  public.shares_project_with(uuid)
to authenticated;

-- ---------------------------------------------------------------------------
-- 3. SELECT policies (webhook_deliveries intentionally has none: no client access)
-- ---------------------------------------------------------------------------

create policy "profiles: self and project mates can read"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.shares_project_with(id));

create policy "projects: members can read"
  on public.projects for select to authenticated
  using (public.is_member(id));

create policy "project_members: members can read"
  on public.project_members for select to authenticated
  using (public.is_member(project_id));

create policy "project_invites: owners can read"
  on public.project_invites for select to authenticated
  using (public.is_member(project_id, 'owner'));

create policy "board_columns: members can read"
  on public.board_columns for select to authenticated
  using (public.is_member(project_id));

create policy "cards: members can read"
  on public.cards for select to authenticated
  using (public.is_member(project_id));

create policy "card_events: members can read"
  on public.card_events for select to authenticated
  using (public.is_member(project_id));

create policy "comments: members can read"
  on public.comments for select to authenticated
  using (public.is_member(project_id));

create policy "today_items: owner can read"
  on public.today_items for select to authenticated
  using (user_id = (select auth.uid()));

create policy "integrations: owners can read"
  on public.integrations for select to authenticated
  using (public.is_member(project_id, 'owner'));

-- ---------------------------------------------------------------------------
-- 4. Realtime: only tables the board UI subscribes to
-- ---------------------------------------------------------------------------

alter publication supabase_realtime add table
  public.projects, public.project_members, public.board_columns, public.cards, public.comments;
