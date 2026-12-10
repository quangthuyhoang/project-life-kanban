-- Core schema for every MVP table (ARCHITECTURE.md §5).
-- RLS is enabled everywhere with no policies yet, so clients have no access until #8 adds read policies.

-- ---------------------------------------------------------------------------
-- 1. Enums
-- ---------------------------------------------------------------------------

create type public.project_kind as enum ('business', 'personal');
create type public.member_role as enum ('owner', 'editor', 'approver', 'viewer');
create type public.column_category as enum (
  'inbox', 'backlog', 'todo', 'in_progress', 'blocked', 'pending_approval', 'done'
);
create type public.card_source as enum ('manual', 'github_issue', 'gmail', 'gcal', 'claude');
-- Which channel made a change; the human it is attributed to lives in card_events.actor_id.
create type public.event_origin as enum ('user', 'claude', 'github', 'system');
create type public.sync_state as enum ('none', 'pending', 'done', 'failed');
create type public.comment_author as enum ('user', 'claude');
create type public.comment_kind as enum ('note', 'question', 'answer');
create type public.integration_provider as enum ('github');

-- ---------------------------------------------------------------------------
-- 2. Trigger functions
-- ---------------------------------------------------------------------------

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Every card update bumps version, so the API can reject writes based on a stale copy.
create function public.bump_card_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.version = old.version + 1;
  return new;
end;
$$;

-- Only triggers call these; nobody needs to call them directly.
revoke execute on function public.set_updated_at() from public, anon, authenticated;
revoke execute on function public.bump_card_version() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------

-- Profiles ------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  avatar_url text,
  timezone text not null default 'America/Chicago',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Projects and membership ---------------------------------------------------

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  kind public.project_kind not null default 'personal',
  color text not null default '#6366f1' check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon text,
  is_private_inbox boolean not null default false,
  archived_at timestamptz,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Each user has exactly one private Life Inbox.
create unique index projects_one_inbox_per_user
  on public.projects (created_by)
  where is_private_inbox;

create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

create table public.project_members (
  project_id uuid references public.projects on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  role public.member_role not null,
  added_by uuid references public.profiles (id),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

-- The primary key covers lookups by project; this covers "which projects am I in".
create index project_members_user_id_idx on public.project_members (user_id);

-- Only a hash of the invite token is stored, so a database leak can't be used to join projects.
create table public.project_invites (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  role public.member_role not null check (role <> 'owner'),
  token_hash text not null unique,
  locked_email text check (locked_email = lower(locked_email)),
  max_uses int not null default 1 check (max_uses between 1 and 50),
  uses int not null default 0 check (uses between 0 and max_uses),
  expires_at timestamptz not null,
  created_by uuid not null references public.profiles (id),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- Boards --------------------------------------------------------------------

create table public.board_columns (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  category public.column_category not null,
  position double precision not null,
  wip_limit int check (wip_limit > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, slug),
  -- Target of the composite FK on cards, which keeps a card inside its own project's columns.
  unique (project_id, id)
);

create index board_columns_project_position_idx on public.board_columns (project_id, position);

create trigger board_columns_set_updated_at
  before update on public.board_columns
  for each row execute function public.set_updated_at();

create table public.cards (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  column_id uuid not null,
  title text not null check (char_length(title) between 1 and 200),
  body_md text not null default '',
  position double precision not null,
  priority smallint not null default 0 check (priority between 0 and 3),
  due_at timestamptz,
  start_at timestamptz,
  assignee_id uuid references public.profiles (id) on delete set null,
  critical boolean not null default false,
  critical_reason text,
  source public.card_source not null default 'manual',
  external_ref text,
  external_url text,
  version int not null default 1,
  created_by uuid not null references public.profiles (id),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A card can't sit in another project's column.
  foreign key (project_id, column_id) references public.board_columns (project_id, id),
  unique (project_id, external_ref),
  -- Target of the composite FK on comments.
  unique (project_id, id)
);

create index cards_column_position_idx on public.cards (column_id, position);
create index cards_open_assignee_idx on public.cards (assignee_id) where completed_at is null;
create index cards_open_due_idx on public.cards (due_at) where completed_at is null;

create trigger cards_set_updated_at
  before update on public.cards
  for each row execute function public.set_updated_at();

create trigger cards_bump_version
  before update on public.cards
  for each row execute function public.bump_card_version();

-- Activity and sync outbox --------------------------------------------------

create table public.card_events (
  id bigint generated always as identity primary key,
  card_id uuid references public.cards on delete cascade,
  project_id uuid not null references public.projects on delete cascade,
  actor_id uuid references public.profiles (id),
  origin public.event_origin not null,
  kind text not null check (
    kind in ('created', 'updated', 'moved', 'completed', 'reopened', 'commented', 'deleted')
  ),
  diff jsonb not null default '{}',
  sync_state public.sync_state not null default 'none',
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);

-- Keeps the outbox worker's "next pending event" scan small.
create index card_events_pending_idx on public.card_events (id) where sync_state = 'pending';
create index card_events_project_created_idx on public.card_events (project_id, created_at desc);

-- Comments and Claude questions ---------------------------------------------

create table public.comments (
  id uuid primary key default gen_random_uuid(),
  -- Denormalized from the card so RLS and Realtime can filter without a join.
  project_id uuid not null,
  card_id uuid not null,
  author_type public.comment_author not null,
  author_id uuid not null references public.profiles (id),
  kind public.comment_kind not null default 'note',
  body text not null check (char_length(body) between 1 and 4000),
  options jsonb check (options is null or jsonb_typeof(options) = 'array'),
  answer_to uuid references public.comments (id) on delete cascade,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, card_id) references public.cards (project_id, id) on delete cascade
);

create index comments_card_created_idx on public.comments (card_id, created_at);
create index comments_open_questions_idx on public.comments (project_id)
  where kind = 'question' and resolved_at is null;

create trigger comments_set_updated_at
  before update on public.comments
  for each row execute function public.set_updated_at();

-- Today ---------------------------------------------------------------------

create table public.today_items (
  user_id uuid references public.profiles on delete cascade,
  day date not null,
  card_id uuid references public.cards on delete cascade,
  rank double precision not null,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, day, card_id)
);

-- Integrations --------------------------------------------------------------

create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  provider public.integration_provider not null,
  config jsonb not null default '{}',
  installation_id bigint,
  cursor jsonb not null default '{}',
  status text not null default 'active' check (status in ('active', 'paused', 'error')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, provider)
);

create trigger integrations_set_updated_at
  before update on public.integrations
  for each row execute function public.set_updated_at();

create table public.webhook_deliveries (
  delivery_id text primary key,
  event text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  status text not null default 'received' check (
    status in ('received', 'processed', 'ignored', 'failed')
  )
);

-- ---------------------------------------------------------------------------
-- 4. Row level security (policies arrive in a later migration)
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.project_invites enable row level security;
alter table public.board_columns enable row level security;
alter table public.cards enable row level security;
alter table public.card_events enable row level security;
alter table public.comments enable row level security;
alter table public.today_items enable row level security;
alter table public.integrations enable row level security;
alter table public.webhook_deliveries enable row level security;

-- ---------------------------------------------------------------------------
-- 5. Table comments
-- ---------------------------------------------------------------------------

comment on table public.profiles is 'One row per signed-in user; timezone decides what "today" means for them.';
comment on table public.projects is 'A board and the sharing boundary; each user also has one private Life Inbox project.';
comment on table public.project_members is 'Who can see a project and with which role.';
comment on table public.project_invites is 'Shareable invite links; only a hash of the token is stored.';
comment on table public.board_columns is 'Ordered columns of a project board, each tagged with a workflow category.';
comment on table public.cards is 'Tasks on a board, including ones synced from GitHub, Gmail, Calendar or Claude.';
comment on table public.card_events is 'Per-card activity feed that also serves as the outbound sync outbox.';
comment on table public.comments is 'Notes on a card, plus questions from Claude and the answers to them.';
comment on table public.today_items is 'A user''s personal ranked list of cards for a given day.';
comment on table public.integrations is 'External systems linked to a project, such as a GitHub repo.';
comment on table public.webhook_deliveries is 'Incoming webhook delivery ids, kept for dedupe and debugging.';
