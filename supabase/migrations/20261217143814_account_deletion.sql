-- Account deletion policy (#37): authorship survives as "Deleted user", and a user who is the only
-- owner of a shared project can't be deleted until they transfer ownership or delete the project.

-- ---------------------------------------------------------------------------
-- 1. Authorship columns keep their rows when the author is deleted (set null)
-- ---------------------------------------------------------------------------

alter table public.projects alter column created_by drop not null;
alter table public.projects drop constraint projects_created_by_fkey;
alter table public.projects
  add constraint projects_created_by_fkey
  foreign key (created_by) references public.profiles (id) on delete set null;

alter table public.cards alter column created_by drop not null;
alter table public.cards drop constraint cards_created_by_fkey;
alter table public.cards
  add constraint cards_created_by_fkey
  foreign key (created_by) references public.profiles (id) on delete set null;

alter table public.comments alter column author_id drop not null;
alter table public.comments drop constraint comments_author_id_fkey;
alter table public.comments
  add constraint comments_author_id_fkey
  foreign key (author_id) references public.profiles (id) on delete set null;

alter table public.card_events drop constraint card_events_actor_id_fkey;
alter table public.card_events
  add constraint card_events_actor_id_fkey
  foreign key (actor_id) references public.profiles (id) on delete set null;

alter table public.project_members drop constraint project_members_added_by_fkey;
alter table public.project_members
  add constraint project_members_added_by_fkey
  foreign key (added_by) references public.profiles (id) on delete set null;

-- Invites are access grants, not content: a deleted user's open links should stop working.
alter table public.project_invites drop constraint project_invites_created_by_fkey;
alter table public.project_invites
  add constraint project_invites_created_by_fkey
  foreign key (created_by) references public.profiles (id) on delete cascade;

-- ---------------------------------------------------------------------------
-- 2. Block deleting the sole owner of a shared project
-- ---------------------------------------------------------------------------

create function public.prevent_deleting_sole_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_ids uuid[];
begin
  select array_agg(m.project_id)
  into v_project_ids
  from public.project_members m
  join public.projects p on p.id = m.project_id
  where m.user_id = old.id
    and m.role = 'owner'
    and not p.is_private_inbox
    and not exists (
      select 1
      from public.project_members other
      where other.project_id = m.project_id
        and other.role = 'owner'
        and other.user_id <> old.id
    );

  if v_project_ids is not null then
    raise exception 'user is the only owner of shared projects'
      using errcode = 'restrict_violation',
            detail = 'project ids: ' || array_to_string(v_project_ids, ', '),
            hint = 'Transfer ownership to another member or delete the projects first.';
  end if;

  return old;
end;
$$;

create trigger on_profile_deleting_check_owned_projects
  before delete on public.profiles
  for each row execute function public.prevent_deleting_sole_owner();

revoke execute on function public.prevent_deleting_sole_owner() from public, anon, authenticated;
