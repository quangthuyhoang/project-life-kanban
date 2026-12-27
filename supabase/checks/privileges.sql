-- Read-only privilege check for a deployed database: one row per violation, none when clients can read what the
-- policies allow and nothing more.
-- db-migrate.yml runs it after `db push`, because hosted default privileges can re-grant what a
-- migration revoked. Mirrors the privilege assertions in tests/database/03_rls and 04_today
-- without their fixtures, so it never writes to the cloud database.
with
  -- Named explicitly (the cast fails if the function is missing) so the general rule below
  -- can never pass just because the function is gone.
  today_candidates as (
    select 'anon can execute function' as problem, 'today_candidates(date)' as target
    where has_function_privilege('anon', 'public.today_candidates(date)'::regprocedure, 'execute')
  ),
  anon_functions as (
    select 'anon can execute function' as problem, p.oid::regprocedure::text as target
    from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
  ),
  write_grants as (
    select format('%s has %s on', roles.grantee, privs.privilege) as problem,
           c.oid::regclass::text as target
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    cross join (values ('anon'), ('authenticated')) as roles (grantee)
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) as privs (privilege)
    where n.nspname = 'public'
      and c.relkind in ('r', 'p', 'v', 'm', 'f')
      -- has_any_column_privilege also catches column-level INSERT and UPDATE grants.
      and case when privs.privilege in ('INSERT', 'UPDATE')
               then has_any_column_privilege(roles.grantee, c.oid, privs.privilege)
               else has_table_privilege(roles.grantee, c.oid, privs.privilege) end
  ),
  -- The opposite failure: a read policy whose table was never granted, so the app can't read it at all.
  missing_reads as (
    select 'authenticated cannot SELECT from' as problem,
           format('%I.%I', policies.schemaname, policies.tablename) as target
    from pg_catalog.pg_policies as policies
    where policies.schemaname = 'public'
      and policies.cmd = 'SELECT'
      and 'authenticated' = any (policies.roles)
      and not has_table_privilege(
        'authenticated', format('%I.%I', policies.schemaname, policies.tablename), 'SELECT')
  ),
  rls_off as (
    select 'RLS disabled on' as problem, c.oid::regclass::text as target
    from pg_catalog.pg_class as c
    join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
  )
select distinct problem, target
from (
  select * from today_candidates
  union all select * from anon_functions
  union all select * from write_grants
  union all select * from missing_reads
  union all select * from rls_off
) as violations
order by problem, target;
