-- Explicit read grants for the web app. RLS policies only filter rows: without a SELECT grant every read is denied.
-- Supabase used to grant SELECT on new public tables to the client roles; hosted projects no longer do, so signed-in
-- users could not read any table in the cloud while local development still worked.

-- Start from nothing, so local and hosted databases end up with the same privileges.
revoke select on all tables in schema public from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke select on tables from anon, authenticated;

-- Every table with a SELECT policy for signed-in users. webhook_deliveries is left out on purpose (no client access),
-- and anon gets nothing: the app reads only after sign-in. A new client-readable table needs its own grant.
grant select on
  public.board_columns,
  public.card_events,
  public.cards,
  public.comments,
  public.integrations,
  public.profiles,
  public.project_invites,
  public.project_members,
  public.projects,
  public.today_items
to authenticated;
