-- Account deletion policy (#37): authorship in shared projects survives as "Deleted user", projects with
-- no other members go with the account, and the only owner of a shared project can't be deleted until
-- they transfer ownership or delete the project.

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
-- 2. Settle the user's projects before the account goes away
-- ---------------------------------------------------------------------------

-- A project with no other members is deleted, like the Life Inbox: nobody else can see it, so keeping
-- it would only leave an orphan. A project shared with others needs another owner first.
create function public.settle_projects_before_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_ids uuid[];
begin
  -- Hold the user's projects until commit, so nobody joins one just before it is deleted and two
  -- co-owners can't both leave at once. Locking in id order keeps parallel deletions from deadlocking.
  perform p.id
  from public.projects p
  join public.project_members m on m.project_id = p.id
  where m.user_id = old.id
  order by p.id
  for update of p;

  delete from public.projects p
  using public.project_members m
  where m.project_id = p.id
    and m.user_id = old.id
    and not exists (
      select 1
      from public.project_members other
      where other.project_id = p.id
        and other.user_id <> old.id
    );

  -- Every project left has other members. Raising here also undoes the deletes above.
  select array_agg(m.project_id order by m.project_id)
  into v_project_ids
  from public.project_members m
  where m.user_id = old.id
    and m.role = 'owner'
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

create trigger on_profile_deleting_settle_projects
  before delete on public.profiles
  for each row execute function public.settle_projects_before_user_delete();

revoke execute on function public.settle_projects_before_user_delete() from public, anon, authenticated;
