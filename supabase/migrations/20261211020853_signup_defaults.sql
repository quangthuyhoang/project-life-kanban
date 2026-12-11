-- Sign-up defaults: every new auth user gets a profile and a private Life Inbox with its columns.
-- Sign-up happens inside Supabase Auth, not our API, so a trigger on auth.users is the reliable hook.

-- ---------------------------------------------------------------------------
-- 1. Column templates (ARCHITECTURE.md §5)
-- ---------------------------------------------------------------------------

-- Also reused by the FastAPI service in Phase 1 when it creates projects from a template.
create function public.create_default_columns(p_project_id uuid, p_template text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inserted int;
begin
  insert into public.board_columns (project_id, name, slug, category, position)
  select p_project_id, t.name, t.slug, t.category::public.column_category, t.position
  from (
    values
      ('business',   'Backlog',          'backlog',          'backlog',          1000),
      ('business',   'To do',            'to-do',            'todo',             2000),
      ('business',   'In progress',      'in-progress',      'in_progress',      3000),
      ('business',   'Pending approval', 'pending-approval', 'pending_approval', 4000),
      ('business',   'Done',             'done',             'done',             5000),
      ('life_inbox', 'Needs review',     'needs-review',     'inbox',            1000),
      ('life_inbox', 'To do',            'to-do',            'todo',             2000),
      ('life_inbox', 'Waiting',          'waiting',          'blocked',          3000),
      ('life_inbox', 'Done',             'done',             'done',             4000),
      ('family',     'To do',            'to-do',            'todo',             1000),
      ('family',     'Doing',            'doing',            'in_progress',      2000),
      ('family',     'Done',             'done',             'done',             3000)
  ) as t(template, name, slug, category, position)
  where t.template = p_template;

  -- No rows means the template name is unknown; the exception also undoes the (empty) insert.
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    raise exception 'unknown column template: %', p_template;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Sign-up trigger
-- ---------------------------------------------------------------------------

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inbox_id uuid;
begin
  -- Google sends full_name; other providers may send name. Empty values fall through to the
  -- email prefix, and a final '' keeps a user without an email (e.g. phone sign-up) from failing.
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      nullif(split_part(new.email, '@', 1), ''),
      ''
    ),
    new.raw_user_meta_data ->> 'avatar_url'
  );

  insert into public.projects (name, kind, is_private_inbox, icon, created_by)
  values ('Life Inbox', 'personal', true, '📥', new.id)
  returning id into v_inbox_id;

  insert into public.project_members (project_id, user_id, role, added_by)
  values (v_inbox_id, new.id, 'owner', new.id);

  perform public.create_default_columns(v_inbox_id, 'life_inbox');

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 3. Account deletion
-- ---------------------------------------------------------------------------

-- projects.created_by has no on-delete action, so the inbox created above would make every user
-- undeletable. The private inbox is never shared, so it goes with its owner; its columns, cards and
-- membership cascade from the project. Shared projects a user created still block deletion on purpose.
create function public.delete_private_inbox()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.projects
  where created_by = old.id and is_private_inbox;
  return old;
end;
$$;

create trigger on_profile_deleted
  before delete on public.profiles
  for each row execute function public.delete_private_inbox();

-- ---------------------------------------------------------------------------
-- 4. Privileges: only triggers and the API's privileged connection call these
-- ---------------------------------------------------------------------------

revoke execute on function
  public.create_default_columns(uuid, text),
  public.handle_new_user(),
  public.delete_private_inbox()
from public, anon, authenticated;
