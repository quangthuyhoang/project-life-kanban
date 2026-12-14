-- Provisioning helper + backfill: users created before the sign-up trigger existed (or before the
-- migrations reached the cloud project) get the same profile and Life Inbox as new sign-ups.

-- ---------------------------------------------------------------------------
-- 1. One provisioning body, shared by the trigger and the backfill
-- ---------------------------------------------------------------------------

create function public.provision_user(p_user_id uuid, p_email text, p_meta jsonb)
returns void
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
    p_user_id,
    coalesce(
      nullif(p_meta ->> 'full_name', ''),
      nullif(p_meta ->> 'name', ''),
      nullif(split_part(p_email, '@', 1), ''),
      ''
    ),
    p_meta ->> 'avatar_url'
  );

  insert into public.projects (name, kind, is_private_inbox, icon, created_by)
  values ('Life Inbox', 'personal', true, '📥', p_user_id)
  returning id into v_inbox_id;

  insert into public.project_members (project_id, user_id, role, added_by)
  values (v_inbox_id, p_user_id, 'owner', p_user_id);

  perform public.create_default_columns(v_inbox_id, 'life_inbox');
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.provision_user(new.id, new.email, new.raw_user_meta_data);
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Backfill
-- ---------------------------------------------------------------------------

-- Provisioning is all-or-nothing in one transaction, so "no profile" means nothing was created.
-- A user with a profile but a missing inbox is not repaired here.
-- Safe to re-run: users that already have a profile are skipped; an empty database returns 0.
create function public.backfill_user_defaults()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user record;
  v_count integer := 0;
begin
  for v_user in
    select u.id, u.email, u.raw_user_meta_data
    from auth.users u
    where not exists (select 1 from public.profiles p where p.id = u.id)
  loop
    perform public.provision_user(v_user.id, v_user.email, v_user.raw_user_meta_data);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Privileges: only the trigger and the privileged connection call these
-- ---------------------------------------------------------------------------

revoke execute on function
  public.provision_user(uuid, text, jsonb),
  public.backfill_user_defaults()
from public, anon, authenticated;

select public.backfill_user_defaults();
