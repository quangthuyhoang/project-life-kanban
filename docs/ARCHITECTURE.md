# Life Kanban: Architecture

> Status: **Draft v0.4** · 2026-11-30 · Owner: Quang Hoang
> Companion: [ROADMAP.md](./ROADMAP.md)
> Mode: **home use only**. Not deployed to production yet.

---

## 1. What we're building

One phone-first board for every part of life and business:

- **Project boards** (Trello-style). Each project, business or personal, has its own columns (Backlog → To do → In progress → Pending approval → Done).
- **Today view**: one mixed list of cards from all projects. You order it each morning and work through it.
- **Integrations keep boards current without manual updates:**
  - **GitHub**: two-way sync between a repo's **Issues** and a project board (e.g. the Kit repo).
  - **Gmail + Google Calendar, through Claude**: Claude triages your inbox and calendar, then creates or updates cards and asks you questions on them.
- **Sharing**: invite family, friends, partners and employees (all with Google accounts) to *specific* projects with a role.

**MVP = all of the above, running from a computer at home.** Post-MVP items are listed in the roadmap.

**Not in MVP:** production hosting (Fly.io), `TASKS.md` sync (repo tasks get migrated to Issues separately), native apps, offline editing, push notifications, our backend reading Gmail directly.

---

## 2. Key decisions

| Area | Choice | Why |
|---|---|---|
| Frontend | Vue 3 + Vite + TypeScript, Pinia, Vue Router, Tailwind, `vite-plugin-pwa` | Matches project standard. As a PWA it installs to the phone home screen with no app store. |
| Frontend hosting | **GitHub Pages** at `https://<github-user>.github.io/project-life-kanban/`, deployed by GitHub Actions | The repo is **private**, so Pages needs a paid GitHub plan (Pro or higher). The site itself is public but only a static shell; all data sits behind Google sign-in + RLS. |
| Backend | **FastAPI** (Python 3.12, `uv`) on a **home computer** in Docker Compose, made public via **Tailscale Funnel** (`https://<machine>.<tailnet>.ts.net`) | Claude's connector and GitHub webhooks call in from the internet, so the API needs a public HTTPS URL. Funnel gives a stable one for free, with no router port-forwarding. The same container moves to Fly.io unchanged when it's time for production. |
| Accounts + DB | **Supabase** (cloud, Free plan): Auth (Google sign-in), Postgres, Realtime, Row-Level Security | Accounts, sessions and per-project permissions without writing auth. Cloud-hosted so phones and invitees reach it from anywhere. |
| Reads vs. writes | **Reads:** the PWA queries Supabase directly under RLS. **Writes:** all go through FastAPI **services**. UI (REST), Claude (MCP) and GitHub (webhooks) call the same functions. | Boards stay readable on your phone even if the home server is asleep. One write path means every change follows the same rules and lands in `card_events` (activity feed + sync outbox). |
| Live updates | Supabase Realtime pushes row changes to open clients | Phone and desktop stay in sync with no polling. |
| Claude integration | **Remote MCP server** at `/mcp` inside FastAPI, auth via **Supabase OAuth 2.1 server** | Claude uses *its own* Gmail/Calendar connectors and writes to the board through our tools. No Google app verification and no AI bill in our app. |
| GitHub integration | **GitHub App**, Issues only (signed webhooks + short-lived installation tokens) | Scoped per repo. No long-lived personal tokens. |
| Invites | **Shareable invite links** + Google sign-in | Every invitee has Google, so no email provider is needed. |
| DB migrations | Supabase CLI SQL migrations (`supabase/migrations`) | RLS policies, triggers and functions are SQL anyway. |
| API types | `openapi-typescript` generates TS types from FastAPI's OpenAPI. `supabase gen types` generates DB types for direct reads. | Python and TypeScript can't drift apart. |

---

## 3. System diagram

```mermaid
flowchart LR
  subgraph client["Phone / desktop"]
    PWA["Vue PWA (github.io)"]
  end

  subgraph supa["Supabase cloud"]
    AUTH["Auth + OAuth 2.1 server"]
    DB[("Postgres + RLS")]
    RT["Realtime"]
  end

  subgraph home["Home computer via Tailscale Funnel"]
    API["FastAPI REST /api"]
    MCP["MCP server /mcp"]
    WH["/webhooks/github"]
    WK["Sync worker: outbox + reconcile"]
  end

  GH["GitHub repo: Issues"]
  CL["Claude: chat, mobile, Duet, scheduled task"]
  G["Gmail + Calendar"]

  PWA -->|sign in| AUTH
  PWA -->|reads via RLS| DB
  PWA -->|writes + JWT| API
  RT -->|live changes| PWA
  API --> DB
  MCP --> DB
  WH --> DB
  WK --> DB
  DB --> RT
  WK -->|labels, close, reopen| GH
  GH -->|webhooks| WH
  CL -->|MCP tools, OAuth| MCP
  CL -->|its own connectors| G
```

---

## 4. Core flows

### 4.1 You move a card on your phone
1. PWA updates optimistically → `PATCH /api/cards/{id}` with `column_id`, `position` and `version`.
2. FastAPI checks your role → updates `cards` + inserts a `card_events` row **in one transaction**. A stale `version` returns `409`; the client refetches.
3. Realtime pushes the change to your other devices and to other project members.
4. Sync worker picks up the event. If the project is linked to GitHub, it updates the issue's labels and open/closed state.
5. The resulting GitHub webhook is recognized as our own and ignored (see §8.3).

If the home server is unreachable, the PWA shows a banner ("Home server unreachable: you can view, but changes are paused."; when the server answers but is unhealthy, "The server is having trouble: you can view, but changes are paused.") and keeps the board readable.

### 4.2 Someone edits the issue on GitHub
1. Webhook arrives → verify HMAC signature → record `X-GitHub-Delivery` (dedupe) → queue → reply `202` in well under 1 s.
2. Worker maps the issue to its card via `external_ref` → applies the change with `origin = github`. No outbound sync for that event.

### 4.3 Claude's morning triage
Runs as a Claude **scheduled task** (weekday mornings) or on demand from chat/Duet. Prompt draft: [Appendix A](#appendix-a-morning-triage-prompt-draft).
1. Claude reads Gmail (last 24 h) and Calendar (next 48 h) with its own connectors.
2. For each item that needs you: `upsert_card` into your private **Life Inbox** project, keyed `gmail:<threadId>` / `gcal:<eventId>`. Re-runs update cards and never duplicate them.
3. Sets `critical` + `critical_reason` (e.g. "contract due tomorrow").
4. Where it needs a decision: `ask_question` (optional quick-reply options).
5. Reads your answers from the last run (`list_answers`) and acts on them.

### 4.4 Today view
See §6.

---

## 5. Data model

All tables have RLS enabled. `id` columns are UUIDs. Times are `timestamptz` (UTC); each user's `timezone` decides what "today" means. A `due_at` without a time is stored as 23:59 in the user's timezone and shown without a time.

| Table | Key columns | Notes |
|---|---|---|
| `profiles` | `id` (= `auth.users.id`), `display_name`, `avatar_url`, `timezone` | Created on first sign-in (trigger); `backfill_user_defaults()` covers users who signed in before the migrations existed. |
| `projects` | `id`, `name`, `kind` (`business` \| `personal`), `color`, `icon`, `is_private_inbox`, `archived_at`, `created_by` | Sharing boundary. |
| `project_members` | `project_id`, `user_id`, `role` (`owner` \| `editor` \| `approver` \| `viewer`), `added_by`, `added_at`, `replica_id` | PK (`project_id`, `user_id`). `replica_id` is random and only there as the replica identity (§12). |
| `project_invites` | `id`, `project_id`, `role`, `token_hash`, `locked_email` (nullable), `max_uses`, `uses`, `expires_at`, `created_by`, `revoked_at` | Raw token is never stored. |
| `board_columns` | `id`, `project_id`, `name`, `slug`, `category`, `position`, `wip_limit` | `category` ∈ `inbox, backlog, todo, in_progress, blocked, pending_approval, done`. Named to avoid confusion with `information_schema.columns`. |
| `cards` | `id`, `project_id`, `column_id`, `title`, `body_md`, `position` (float), `priority` (0–3), `due_at`, `start_at`, `assignee_id`, `critical`, `critical_reason`, `source`, `external_ref`, `external_url`, `version`, `created_by`, `completed_at`, timestamps | `source` ∈ `manual, github_issue, gmail, gcal, claude`. Unique (`project_id`, `external_ref`). |
| `card_events` | `id` (bigint identity), `card_id`, `project_id`, `actor_id`, `origin` (`user` \| `claude` \| `github` \| `system`), `kind`, `diff` (jsonb), `sync_state`, `attempts`, `last_error`, `created_at` | Activity feed **and** sync outbox. `actor_id` = the human the change is attributed to; `origin` = which channel made it. |
| `comments` | `id`, `project_id`, `card_id`, `author_type` (`user` \| `claude`), `author_id`, `kind` (`note` \| `question` \| `answer`), `body`, `options` (jsonb), `answer_to`, `resolved_at` | Claude's questions + your answers. `project_id` is denormalized for RLS and Realtime filters. |
| `today_items` | `user_id`, `day` (date), `card_id`, `rank`, `done_at`, `replica_id` | PK (`user_id`, `day`, `card_id`). Personal; never shared. `replica_id` is random and only there as the replica identity (§12). |
| `integrations` | `id`, `project_id`, `provider` (`github`), `config` (jsonb: `repo`, `label_map`), `installation_id`, `cursor` (jsonb), `status`, `last_error` | One per linked repo. |
| `webhook_deliveries` | `delivery_id` (PK), `event`, `received_at`, `processed_at`, `status` | Dedupe + debugging. |

**Account deletion (decided in #37):** deleting a user removes their private Life Inbox, any project with no other members, and their invites. What they authored in shared projects (`projects.created_by`, `cards.created_by`, `comments.author_id`, `card_events.actor_id`, `project_members.added_by`) is set to null and shown as "Deleted user". A user who is the **only owner** of a shared project can't be deleted (`restrict_violation`, with the project ids in the error detail) until they promote another member to owner or delete the project. A delete-account UI and API service come later.

**`external_ref` formats:** `gh:<owner>/<repo>#<n>` · `gmail:<threadId>` · `gcal:<eventId>`

**Default column templates**

| Template | Columns (category) |
|---|---|
| Business | Backlog (backlog) · To do (todo) · In progress (in_progress) · Pending approval (pending_approval) · Done (done) |
| Life Inbox (private) | Needs review (inbox) · To do (todo) · Waiting (blocked) · Done (done) |
| Family / shared life | To do (todo) · Doing (in_progress) · Done (done) |

**Ordering:** cards use float `position`. Inserting between two cards takes the midpoint; a column is renumbered when gaps get too small.

**Email privacy:** Gmail cards store only sender, subject, a ≤200-char summary and a link back to Gmail, never full message bodies.

---

## 6. Today view

**Candidates** for user U on day D (U's timezone), from projects U belongs to:
1. Cards U pinned to D (`today_items`)
2. **U's cards** that are due on or before D and not done
3. `gcal` cards starting on D (U's private inbox)
4. `critical` cards in U's inbox column
5. U's `in_progress` cards
6. Cards U pinned to an earlier day and didn't finish (the pin has no `done_at`, the card is open, and there is no pin for D or later): they **carry over**, unranked, until done, unpinned or moved to a later day. A `gcal` card that started before D has happened, so it doesn't carry over (another rule may still bring it in)

**U's cards** are those assigned to U, plus unassigned cards in a project U is an `owner` of. In a shared project an unassigned card counts as every owner's and as no other member's, so an owner's list doesn't change when somebody joins.

Left out: cards of archived projects, and cards U pinned to a later day than D (unless U also pinned them to D). That is how "move to tomorrow" works for cards the other rules would bring back.

**Order:** U's manual `rank` for D first. Unranked cards follow, sorted by critical → due time → priority.

**Implementation:** a Postgres function `today_candidates(day)` (security invoker, so RLS applies), which also returns each card's `version`. The PWA calls it directly through Supabase; the MCP `get_today` tool calls the same function.

**Writes** (`/api/today/items`) only ever touch the caller's own list. Pinning, ranking and unpinning need only project membership and write no `card_events`. *Done* completes the card with the usual role rules and sets the pin's `done_at` in one transaction; reopening a card clears `done_at` on everyone's pins. *Tomorrow* moves the pin to the next day and, if the card is due on or before D and the caller may edit it, moves the due date to that day at the same local time (a time the clocks skip is shifted by an hour, staying on that day). *Unpin* and *tomorrow* also delete the caller's earlier unfinished pins of the card, or it would carry over again.

**Phone gestures:** long-press and drag to reorder (a handle with a mouse) · swipe right = done · swipe left = move to tomorrow · tap = card sheet. Each has a button, and reordering has "Move up" / "Move down" in the row's menu. A swipe is any movement more sideways than up or down, long or as a quick flick, that starts away from the screen edges, which belong to the phone's "back" gesture; scrolling wins. While a finger or mouse button is down on the list it is not redrawn (`useFrozenWhilePressed`), since the drag library and a swipe act on the row that was pressed, and only a drag that really started saves an order. Since that list may be old, a drop (and "Move up" / "Move down") is read as on the board, "between these two cards", and only that card is moved, in the list as it is now (`lib/todayDrop.ts`, sharing `lib/boardDrop.ts`): after the one above; if that has gone, before the one below; if both have, at the end it was dropped at. Nothing is written if it was put back where it was or is already there. If meanwhile the card left the list, was marked done or changed place (a new rank and new neighbors), nothing is written and the `failures` store says so. A reorder that has to be planned again when it is sent (see below) places that one card the same way, in the server's list.

**Order that survives a reload:** only pins have ranks, so a reorder pins the cards down to the last one that is out of the database's own order, rewriting as few ranks as it can (`lib/todayOrder.ts`). A pinned card carries over if left unfinished. *Done* on an unpinned card pins it at the end of the ranked cards, and the app sends that rank itself, so that a reorder made before the answer is planned on what the server will have. The row stays where it was until the app is restarted, and after that too if no unranked card was above it. Ranks planned on something that may not be so (an earlier write failed, or a pin's rank is not read yet) are planned again from the server's list when the write is sent.

**Undo** (after done or tomorrow; the newest action only) restores column, position, due date and pins through the ordinary endpoints: the card on the version the action returned, so anybody else's change answers `409` and nothing is overwritten. A `409` for a card that already reads as Undo wanted counts as done: browsers resend a request after a dropped answer. The web app reads the card and pins just before each action to know what to put back. It is not offered where the role can't move the card back.

**Progress:** "3 of 8 done" from the list on screen, and a ring per project from `week_progress()` (security invoker): cards completed since Monday in U's timezone against open cards due by Sunday or in progress, whoever they are assigned to. Under it, one line with the latest `card_events` entry across the user's projects (reorders within a column left out) opens that card.

Other members' cards show up in your Today view only when assigned to you (unassigned cards: see **U's cards**). Your pins and ranks are never visible to others.

---

## 7. Sharing, roles and invites (MVP)

### Roles (per project)
| Action | viewer | approver | editor | owner |
|---|:-:|:-:|:-:|:-:|
| See project, cards, comments | ✓ | ✓ | ✓ | ✓ |
| Comment / answer questions | ✓ | ✓ | ✓ | ✓ |
| Create, edit, move cards | | | ✓ | ✓ |
| Move cards **out of** Pending approval | | ✓ | | ✓ |
| Rename, recolour, archive the project | | | | ✓ |
| Manage columns + GitHub link | | | | ✓ |
| Invite, change roles, remove members | | | | ✓ |

*Default suggestions:* family → **editor** · employees → **editor** · business partner signing off work → **approver** · friend just following along → **viewer**.

### Invite flow
1. Owner → project **Share** → pick role → choose:
   - **Open link** (good for family): anyone with the link can join, up to `max_uses`, until it expires (default 7 days).
   - **Locked to email** (good for business): only the Google account with that email can join.
2. The app creates a random 32-byte token, sent as 64 hex characters (only its SHA-256 hash is stored, so it is shown once) → `https://<github-user>.github.io/project-life-kanban/invite#<token>` → phone **share sheet** (Web Share API) to text, WhatsApp or email. The token comes after `#`, so it is never sent to GitHub Pages or link-preview bots, and the app sends it to the API only in request bodies.
3. Invitee opens the link → **Sign in with Google** → the preview shows the project's name, icon and colour, the inviter's name and the role ("*Quang invited you to **Littel Lifts – Ops** as Editor*"), and no members, counts or project id → **Accept** → `project_members` row added and one use counted, in one transaction (checks expiry, uses, revoked, archived, email lock).
   - A link that is unknown, expired, revoked, used up or for an archived project always gets the same answer: `404 invite_unavailable`.
   - A live link locked to another email answers `403 invite_wrong_account`, naming neither the project nor the address.
   - Someone who is already a member gets success, even through a dead link: no use is counted and their role stays the same.
4. Owner sees members and pending invites, and can change roles, remove members or revoke links.

Accepting an invite needs the home server to be awake, because it's a write.

### Privacy guardrails
- **The project is the boundary.** Members see every card in a project they belong to and nothing else.
- Each user gets a **private Life Inbox** (`is_private_inbox = true`, can't be shared). Claude's Gmail/Calendar cards **always** land there.
- Moving a card from a private project into a shared one shows a confirmation ("Visible to 3 people").
- Each invited person can connect **their own** Claude to the board. OAuth signs them in as themselves, so Claude only sees their projects.

### Enforcement (defense in depth)
- FastAPI `permissions.py` checks role on every write (REST, MCP, worker).
- Postgres RLS via a `security definer` function `is_member(project_id, min_role)` applies to every read, including the PWA's direct queries and Realtime subscriptions.
- The service-role key exists only on the home server.

---

## 8. GitHub two-way sync (Issues)

Configured per project: `repo` + `label_map`. One GitHub App, installed on the Kit repo first.

### 8.1 Mapping
| Board | GitHub |
|---|---|
| Card title / body | Issue title / body |
| Column (non-done) | Open issue + label from `label_map` (default `status:<column-slug>`) |
| Done-category column | Issue **closed** (reopened → back to To do) |
| Assignee | Assignee (only if the GitHub user is linked to a member) |

- **Webhook events:** `issues` (opened, edited, labeled, unlabeled, closed, reopened, assigned), `installation`.
- **App permissions:** Issues read/write, Metadata read. No Contents access needed.
- **Linking a repo:** imports open issues into the board. Issues without a `status:` label go to Backlog, and the app adds the label.

### 8.2 Reliability
- **Outbox:** the worker claims `card_events` with `FOR UPDATE SKIP LOCKED`, retries with exponential backoff, and after 5 failures marks the event `failed` and shows a sync-error badge on the project.
- **Reconcile job, on startup and every 15 min:** pulls issues updated since `cursor.issues_since`. This catches webhooks missed while the home server was asleep, since GitHub doesn't retry them. It also pushes any outbox events queued while GitHub was unreachable.
- **Dedupe:** skip any `X-GitHub-Delivery` already in `webhook_deliveries`.

### 8.3 Loop + conflict rules
- Every change records its `origin`. The worker only pushes events whose origin isn't `github`.
- Ignore webhooks whose `sender` is our App's bot user.
- Conflicts: last write wins per field (by timestamp). The overwritten value is kept in `card_events.diff`, so nothing is silently lost.

**Later:** `TASKS.md` sync is out of scope. Repo task files will be migrated to Issues separately.

---

## 9. Claude connector (MCP)

**Endpoint:** `https://<machine>.<tailnet>.ts.net/mcp` (Streamable HTTP), built with the official `mcp` Python SDK (`FastMCP`), mounted in FastAPI. FastAPI's lifespan runs `mcp.session_manager.run()`.

**Auth:** Supabase **OAuth 2.1 server** (currently beta) with dynamic client registration.
Claude adds the custom connector → discovers `/.well-known/oauth-protected-resource` → Supabase authorize → **consent page in the Vue app** (`/oauth/consent` on github.io) → token → FastAPI validates the JWT against Supabase JWKS → acts as that user, with their roles.
*Fallback if the beta misbehaves:* a personal API token sent as a request header (header auth is in limited beta in Claude; Claude Code supports headers when adding an MCP server).

**Tools**

| Tool | Purpose |
|---|---|
| `list_projects()` | Projects you can see, with columns + your role |
| `get_board(project)` | Cards grouped by column |
| `get_today(date?)` | Your Today list, in your order |
| `search_cards(query, project?)` | Find cards |
| `upsert_card(project?, external_ref?, title, body?, column?, due_at?, critical?, critical_reason?, source_url?)` | Idempotent create/update. Defaults to your private Life Inbox. |
| `move_card(card, column)` | Respects roles and approval rules |
| `add_comment(card, text)` | Note on a card |
| `ask_question(card, question, options?)` | Shows a **"Claude asks"** chip; you answer in-app |
| `list_answers(since)` | Your replies since the last run |
| `complete_card(card, note?)` | Mark done |

**Guardrails:** no delete tools · Claude can't move cards out of Pending approval · Claude can't invite people or change roles · every action is logged with `actor_type = claude` · rate-limited per user.

**Where it works:** custom connectors added in claude.ai are available in Claude chat, desktop, mobile and Claude Code, and to scheduled tasks. Claude connects from Anthropic's cloud, so **the home server must be awake** when Claude runs. *To verify during Phase 3:* that Claude Duet uses custom connectors. If it doesn't, the scheduled task covers the morning triage.

---

## 10. Frontend structure (`web/`)

```
web/src/
  main.ts · router.ts
  api/          client.ts (writes → FastAPI) + generated API and DB types
                card writes are called through the board store's actions, not from screens
  stores/       auth · me · projects · board · projectAdmin (project and column writes) · today
                · comments · activity (card_events) · failures (writes that failed out of sight)
                · serverStatus
                cardWrites, todayWrites and writeQueue are helpers for the write stores, not stores
                appPinia.ts discards every store but auth and serverStatus when the user changes
  composables/  shared stateful logic (useXxx), e.g. useTimezone, useNow, usePausedReason,
                useRefreshOnResume, useCurrentColumn, useIsOverflowing, useCardSheet, useCardRoute,
                useDiscardQuestion, useCardThread, useActivityFeed, useSwipe, useBoardDrag,
                useColumnDrag, useCardPlacement, useFrozenWhilePressed,
                useLiveChannel with useProjectRealtime, useTodayRealtime, useProjectsRealtime
  lib/          pure helpers: dates (dates/timezones), priority, positions (midpoints),
                permissions (mirrors §7 to disable controls), cardForm, projectForm, columnForm,
                palette, projectTemplates, columnCategories, markdown (+ sanitizer),
                todayList, todayOrder, boardDrop, dragOptions, activity (event → sentence), people,
                uuid, fetchAllRows (pages past PostgREST's 1000-row cap), coalesce, timeout,
                todayDrop,
                realtime (reconnect gate, socket recycling), realtimeEvents (payload checks)
                + supabase.ts, the single Supabase client
  views/        TodayView · ProjectsView · BoardView (with BoardSettings) · SettingsView
                FailureCentre (in the app shell; what was not saved)
                InviteAcceptView · ShareView · OAuthConsentView
  components/   TodayItem · TodayCardSheet · TodayProgress · TodayPinButton · UndoToast
                KanbanColumn · CardItem · CardSheet (bottom sheet) with CardFields, CardAddForm,
                CardMoveList, CardReorder, CardProblem · CardNotes (rendered Markdown, lazy)
                CardDiscussion (CardComments + ActivityFeed, below the card's fields)
                ProjectActivity (board header button and sheet) · TodayActivity (latest line)
                ClaudeQuestion · ProgressRing · MemberList · OfflineBanner
                BottomSheet (shared modal sheet) · DiscardQuestion · CardBadges (due, critical, priority)
                NewProjectSheet, ProjectSettingsSheet (with ProjectFields) · ColumnsSheet
                PausedNotice · StaleNotice
```

**Mobile UX**
- Board (`/projects/:projectId`) = horizontal snap-scroll, one column per screen width, with a row of column buttons on top. From `md` up the columns sit side by side. On viewports at least 32rem tall the board fills the screen and each column scrolls on its own; on shorter ones (landscape phones) the page scrolls.
- Drag within a column (`vue-draggable-plus` / SortableJS, touch-friendly, long-press to start).
- Moving across columns uses a **"Move to…" bottom sheet**, which is more reliable than dragging across columns on a phone. Desktop gets full drag-and-drop.
- Without dragging (keyboards, screen readers, one tap at a time): "Move to…" changes column, and "Move up" / "Move down" in the card sheet reorder within it.
- A card opens at `/projects/:projectId?card=<id>` (so Back closes it, and other screens can link to it). "Move to…" and the unsaved-changes question replace the sheet's content; there is never a second dialog on top.

**Card writes** are actions on the board store (`createCard`, `updateCard`, `moveCard`, `completeCard`). The change shows at once as a layer over the server's cards, so a failure removes only that write's change and a refresh can't undo it. Writes to one card are sent one at a time, each on the version the previous one returned; anybody else's change still answers `409`, and the sheet then keeps the typed text and says what changed. Whenever an answer or a re-read holds changes the write did not ask for, the sheet lists them, their notes included, so a later save never replaces something unseen. Discard during a save goes back to what was sent. A write that sends a `position` reloads the board afterwards, because the server may have renumbered the column. A form's save only follows writes made since it last read the card, so it is never applied over content it has not shown. Requests to the API are abandoned after 20 s (a sleeping home computer never answers); the card is then read again, since the write may have landed. Nothing waits on a session renewal without a limit: judging an answer gives the session 1 s, and then takes the user to be the same. A save slower than a second is marked on the board.

**Dragging on the board** (`composables/useBoardDrag.ts`, one per board; each column owns a SortableJS list). Below `md` a long press lifts a card, which stays in its column, and the columns neither scroll nor snap sideways meanwhile; from `md` up a mouse drags after a few pixels (so a click still opens the card), touch after a long press, and a card may cross columns, with the board scrolling under it. SortableJS gets no list model: on drop its element is put back where it was and Vue redraws from the store, so the screen and the data can't differ, also after a failure. A drop is the same `moveCard` write as "Move to…".

The lists are held still from the `pointerdown` on one until just after the finger or button lifts (`composables/useFrozenWhilePressed.ts`), whether or not a drag starts: SortableJS notes the pressed element and its index at once, so a list that changed under it would leave it stuck or out of step. A refresh that lands meanwhile shows afterwards. Only a drag that really started writes anything. The drop is read as "between these two cards": in the list as it is now the card goes right after the one above; if that one has left, right before the one below; if both have, to the end it was dropped at. It is sent on the card's current version, unless somebody else placed the card (another column or position) while it was held: then on the version the user saw, so the server answers `409` and the user is told. Nothing is written if the card was dropped where it was, or is already there. Permissions and pauses are checked again at the drop; anything that stops or fails the move goes to the `failures` store.

**Today writes** are actions on the `today` store, through the same queue (one queue, as the server runs one person's Today writes one at a time). Changes are laid over the loaded list until a load that started after their answer has arrived. A write is sent on the version shown, or a later one the user's own saves made. When one gets no answer, those waiting behind it share one `/health` check, and if that gets no answer either they fail at once, unsent. A failed one always goes to the `failures` store, never to a message of Today's own (a pin or unpin made from the card sheet is said by its button while that is shown). Pin and unpin can be tried again from there; a failed done, tomorrow or Undo offers the card, and a failed reorder offers Today. Today opens the card sheet itself (`/today?card=<id>`), so Back returns to the list where it was.

**Project and column writes** are actions on the `projectAdmin` store. Renames, colors, icons and column moves show at once and roll back on failure; creating, archiving, restoring and category changes wait for the server. Writes to one project are sent one at a time; card and project writes share that queue (`stores/writeQueue.ts`), which also marks a save slower than a second. A queued column move is worked out from the server's columns when it is sent, so it survives a renumber. A request with no answer may still have landed, so the row is read before anything is said: an update found on the server counts as saved. A create is sent under a client id and, unanswered, sent once more under the same one; only if that fails too and the row isn't there is the user told it may have been created. The store keeps the id for the same request until it succeeds, and knows which creates are on their way, so a form stays disabled after its screen is left and reopened. These rows have no `version`, so the server's answer is handed to the board store, which keeps it over any load that started earlier. A change to or from the `done` category asks first and reloads the board.

**Comments** are read and written by the `comments` store, under the card's fields. They load when the sheet opens, without holding up the fields. A post or an edit of one's own note shows at once and is sent in turn per card; a post goes out under a client id, so the same text sent again is never a second note. An unanswered write is looked up before it is called failed. A failed one puts the text back in its box while the sheet shows that card, and otherwise goes to the `failures` store with "Try again" (an edit is not tried again over a later change) and "Open card", which puts the text back. Typed text lives in the store, survives the sheet switching its content, and counts as unsaved for the discard question. Every member may comment; paused changes and archived projects turn the box off. Comment text goes through the same sanitizing renderer as card notes.

**Activity** is `card_events` read newest first, 25 at a time, keyset by `id`, with moves that only changed `position` filtered out in the query. `lib/activity.ts` turns a row into a sentence and takes anything: an unknown kind or an odd `diff` gives a general one. Names of columns and members are read alongside. It is shown per card (read when the part is opened), per project (a sheet from the board header, closed by Back) and as one line on Today, which is absent if it can't be read.

**Live updates** use Realtime `postgres_changes`, so row-level security decides who receives an insert or update (no Realtime Authorization policies or private channels: those govern Broadcast and Presence). A screen keeps one channel: a board (`useProjectRealtime`: its cards, columns, comments, project row and members), Today (`useTodayRealtime`: cards, columns, projects, own memberships and `today_items`) and Projects (`useProjectsRealtime`). A card open on Today adds its project's channel. A removed member's `DELETE` names nothing (§12), so all three also hear every removal, in any project, unfiltered, and read again.

- *An event is a hint.* A card event that is complete and has a higher `version` is applied (gathered for 50 ms); everything else reads again through the stores' normal loads, which keep pending writes on top. Grouped reads are at most one in flight and one queued, 500 ms apart; a run still out after 60 s, or one whose channel was left, holds nothing back.
- *Nothing is replayed*, so every (re)join reads once. After the network returns or a minute or more hidden, the channel is left and joined afresh on a new socket (a phone suspends the old one without saying so, and an idle tab should not hold a connection: the Free plan has 200). `useRefreshOnResume` waits up to 3 s for that join, so one return means one read. A renewed token reaches an open channel by itself (supabase-js calls `realtime.setAuth`). If Realtime can't connect, nothing is said and the app works as before.
- *The open card:* when the board hears of a newer version that isn't the sheet's own write, an untouched form takes it in and lists what changed. A form with typed text stays on the version it showed, so the save is answered `409` and goes through the usual conflict flow; nothing is replaced unseen.
- *Not live:* people's names and avatars, the project-activity sheet (read on opening and on resume), and deletions made by account removal beyond what the events below name.
- *Limits (Free plan):* 100 messages a second per project. A category change or renumber of a large column sends one message per card per subscriber; past the limit Realtime disconnects, supabase-js reconnects and the rejoin reads everything once.

**Reads have a time limit** (`lib/timeout.ts`), because by itself supabase-js waits for ever and one unanswered read would hold back every live reload behind it. The lists a screen loads (Today, board, Projects, comments, activity, members) get 20 s, per page for paged ones, as API writes do, so that a connection needing 12 s still delivers. Single rows, and reads a write waits on, get 10 s. A late answer is dropped and the load fails like any other. The client also cancels every PostgREST request at 20 s (`db.timeout`), and reads past the browser's HTTP cache (`cache: 'no-store'`): the cache holds an identical GET back while one is open, so a retry would wait behind the read it replaces.

**Stale screens.** When Today, a board or Projects still can't refresh after both retries, `StaleNotice` adds one line with the time of the last good load (below "Changes paused" when that shows, and then with the time only) and the load is tried again after 30 s, 1, 2 and then every 4 minutes while the page is visible.

**Nothing fails silently.** A failed write is said by the sheet or form that made it. If that has gone (closed, navigated away, or closed because the user stopped being an owner), it goes into the `failures` store instead, and `FailureCentre` shows it in the app shell's header on every signed-in screen until dismissed or resolved: what was lost, with "Open card" (a failed save's text goes back into the form), "Try again" (an add, a create or a comment, under the same id; a pin or unpin), "Open board" or "Open Today". It is announced politely. The list and pending writes are in memory only, so the browser is asked to confirm before the page is left while either exists (iOS Safari ignores this), and it is cleared when the user changes. A new write path must report there too.

**Closing a sheet** never drops typed text without asking (`DiscardQuestion`), and Back is one more way of closing it. The card sheet has an entry in the history (`?card=`, `useCardRoute`); the "Columns" and "Project settings" sheets have none, so while one is open a navigation closes it and stays on the board.

**Owner controls** are on the Projects screen ("New project", and Restore in the collapsed "Archived" list) and in the board header ("Columns" and "Project settings" sheets). A board of an archived project is read-only: card controls are turned off the same way as while changes are paused, with that as the reason. Project colors are picked from `lib/palette.ts` (at least 3:1 on both themes); a color from elsewhere is kept until changed. The column names shown for each template mirror the SQL function `create_default_columns`, and a test compares them.

**Card notes** and comments are Markdown with raw HTML off, no images, links limited to http, https and mailto, and the output sanitized. `CardNotes.vue` is the only place that uses `v-html`.

**PWA:** installable, app shell cached, last-loaded data viewable offline (read-only).

**GitHub Pages specifics:** Vite `base: '/project-life-kanban/'`. Copy `index.html` → `404.html` at build so deep links (`/invite/<token>`, `/oauth/consent`, `/auth/callback`) work. Supabase auth uses the **PKCE** flow. Auth redirect URL allowlist (patterns): `https://quangthuyhoang.github.io/project-life-kanban/**` and `http://localhost:5173/project-life-kanban/**` (local `supabase/config.toml` also lists `http://127.0.0.1:5173/project-life-kanban/**` and the `npm run preview` origins `http://localhost:4173/project-life-kanban/**` and `http://127.0.0.1:4173/project-life-kanban/**`). The post-sign-in redirect is kept in localStorage (15 min expiry, validated, cleared on read) so a magic link opened in a new tab keeps the deep link.

---

## 11. Backend structure (`api/`)

```
api/app/
  main.py          FastAPI app; lifespan starts MCP session manager + worker
  config.py        pydantic-settings (env vars)
  db.py            SQLAlchemy 2.0 async engine/session
  auth.py          verify Supabase JWT (JWKS) → CurrentUser
  permissions.py   role checks (single source of truth)
  errors.py        domain errors raised by services (routers/errors.py maps them)
  models/          SQLAlchemy models (mirror SQL migrations)
  schemas/         Pydantic request/response models
  services/        projects · columns · cards · today (+ today_marks) · invites · comments   ← all business logic
  routers/         thin REST layers over services
  mcp/server.py    MCP tools → services
  integrations/github/
                   app_client.py · webhooks.py · issues_sync.py
  worker/          outbox.py · reconcile.py
api/tests/         pytest: services, permissions per role, issue mapping
supabase/tests/    pgTAP (`supabase test db`): schema, signup defaults, RLS, today_candidates
api/Dockerfile     same image runs at home now, on Fly.io later
```

**Repeating a create.** `CommentCreate` takes an optional `id` too: a repeat by the same author on the same card returns the note with no second `commented` event, and any other use of the id is `409 id_unavailable`. `CardCreate` takes an optional `id` chosen by the client. Sending the same create again (a lost answer, or a browser resending the request) returns the card the first one made, with no second event. An id held by any other card (another project, or another member's) is `409 id_unavailable`, which says nothing about that card. `ProjectCreate` and `ColumnCreate` take the same optional `id`: a project repeats for its creator, while still a member; a column for an owner of the same project. A repeated project create adds no second set of columns.

**Writes and transactions.** A service takes an `AsyncSession` plus the caller's user id and `origin` (never a request, so MCP and sync can call it), does its work and flushes, but never commits. The caller owns the transaction: a router wraps the call in `async with session.begin()`, so the change and its `card_events` rows commit together before the response is sent (code after a dependency's `yield` would run too late). After a renumber, a `moved` event records the requested position, not the stored one, so nothing may replay positions from `diff`.

**Locks.** Every card, comment, project and column write locks the project row, then the card, then compares `version`. That serialises writes per project, so two moves into one column can't deadlock while renumbering; anything else that changes positions or columns must take the same project lock first. A person's Today writes are serialised too: each first takes an advisory lock on their user id (`pg_advisory_xact_lock`), then a `KEY SHARE` on their profile, and only then (for *done* and a due-date *tomorrow*) the project and card, and finally their pins: the unfinished ones of earlier days (*unpin* and *tomorrow* delete them), then the day's. Pin, unpin and a pin-only *tomorrow* take no project lock. Accepting an invite locks the project (`lock_project_for_joiner`, the same lock, since the caller is not a member yet), then the invite row, and reads the invite and the membership only after that; revoking takes the same two in the same order. The rules that keep these from deadlocking:

- The advisory lock is only ever a transaction's first lock, so nothing can wait for it while holding something else. A caller must not write anything before a Today service call in the same transaction, or call one for two users.
- Project and card rows are locked `FOR NO KEY UPDATE`. That still excludes other writers but lets the foreign key check of a new pin or event through, so adding a pin never waits for a card write (*done* and a due-date *tomorrow* are card writes themselves, and queue behind the project lock).
- Several people's `today_items` rows are only locked together when cards reopen. Both sides lock in key order: a reopen by (`user_id`, `day`, `card_id`), a Today write all of one person's day by `card_id`.

Account deletion locks the profile before the projects, so it can still deadlock with a card write (Postgres aborts one side, nothing is corrupted); whatever deletes accounts must retry on `40P01`. The `KEY SHARE` above means a person's own Today writes can't be that other side.

**Archived projects** are read-only. `lock_project` enforces it for every board write (409 `project_archived`). Two writes opt out: the project PATCH, only to unarchive, and revoking an invite, which only takes access away. **Projects and columns** have no `version`: the last write wins. They write no `card_events`, except that moving a column into or out of the `done` category completes or reopens its cards in the same transaction. A project always keeps one `done` and one other column (`needs_done_column`, `needs_open_column`). A column's `slug` is set at creation and never changes.

**Errors.** Domain errors map to 404 (missing, or caller not a member), 403, 409 and 422 with the body `{"detail": {"code": "<snake_case>", "message": "<safe text>"}}`; `version_conflict` also carries `current_version`. Request-shape errors keep FastAPI's own 422 body, where `detail` is a list.

The worker runs **in-process** as an asyncio task. That's fine for one machine, and `SKIP LOCKED` keeps it safe if we ever run two.

---

## 12. Security checklist

- Frontend ships only the Supabase **publishable** key (`VITE_SUPABASE_PUBLISHABLE_KEY`). Service-role key, GitHub App private key and webhook secret live in the home server's `.env`, which is never committed.
- RLS on every table, tested with pgTAP (`supabase test db`) locally and in CI.
- **Realtime applies no RLS to `DELETE` events.** Anyone subscribed to a published table, members or not, receives the replica identity of every deleted row (a signed-out client gets the event with nothing in it): the `id` of a card, comment, column or project. `project_members` and `today_items` use a random `replica_id` as their identity, so their events name nothing: a removal doesn't say who left which project. Clients can't read `project_members.replica_id` (a column grant), because Realtime matches a `DELETE` filter against the whole replica identity, so a saved id would tell a former member when a co-member is removed. Never publish a table whose primary key says something, and never set `REPLICA IDENTITY FULL` on a published one (pgTAP checks both). `node scripts/check-realtime-privacy.mjs` checks what non-members and removed members receive, against local Supabase.
- **Reads need a grant as well as a policy.** Hosted Supabase no longer grants `SELECT` on new tables, so a migration that adds a client-readable table must `grant select … to authenticated`. `anon` gets none.
- **Invites:** only a project's owners can read them (RLS), and every column except `token_hash` (a column grant). `project_invites` and `project_members` have column grants only, so `select=*` on them is refused and a new column on either needs its own grant; the privilege check and pgTAP check the hidden columns.
- **Funnel exposes only the API port.** Every route requires a Supabase JWT, an OAuth token or a valid webhook signature, except `/health`, the one unauthenticated route: it returns 200 `{status, db, env, version}`, or 503 with `db: "error"` when the database is unreachable. FastAPI `/docs` is disabled outside local dev.
- Auth status codes: 401 = bad or missing token; 503 = the server cannot verify right now (JWKS unreachable). Clients must not sign out on 503. Client behaviour on 401: refresh the session once and retry; if the refresh is `invalid`, sign out; if the retry still gets 401 after a good refresh, the server rejected a session GoTrue just confirmed (wrong `SUPABASE_URL`, signing-key or issuer/audience mismatch), so the client treats the server as degraded and does not sign out. That state is sticky (`isSessionRejected` in the server-status store): `/health` 200 never clears it, only a successful authenticated call does, and Phase 1 writes must treat it as read-only. Issuer mismatches and JWKS failures are logged at WARNING (never the token); startup warns when a non-local env points at a loopback `SUPABASE_URL`. The web client binds each authenticated request to the user who started it: once someone else (or nobody) is signed in it sends, refreshes and retries nothing, leaves the server status alone and rejects a failed request with `UserChangedError`.
- GitHub webhooks: verify `X-Hub-Signature-256` over the raw body.
- CORS allows only the github.io origin (+ localhost in dev).
- Invite tokens: 32 random bytes, hashed at rest, expiring, revocable, use-counted.
- MCP: validate issuer, audience and expiry; role checks per tool; no destructive tools.
- Minimal email data (§5).

---

## 13. Environments + CI/CD

| Environment | Web | API | Database |
|---|---|---|---|
| Local dev | `npm run dev` | `uv run uvicorn app.main:app --reload` | `supabase start` (Docker) |
| Home (what family uses) | GitHub Pages | Docker Compose on the home computer + `tailscale funnel --bg 8000` | Supabase cloud (Free) |
| Production (later) | GitHub Pages | Fly.io, same image | Supabase Pro |

| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | every PR / push | web: `vue-tsc`, ESLint, Vitest · api: Ruff, Pyright, pytest · db: `supabase test db` · generated types up to date |
| `web-deploy.yml` | push to `main` touching `web/**` | build → `actions/deploy-pages` |
| `db-migrate.yml` | PR or push to `main` touching `supabase/migrations/**` or `supabase/checks/**`; manual (main only) | PR: `db push --dry-run` plan in the job summary · main: `db push`, then a read-only privilege check (`scripts/check-db-privileges.sh`), in environment `home` |
| *(home API)* | manual | `scripts/home-up.sh`: `git pull` → `docker compose up -d --build` |

**Home server requirements:**
- Docker Desktop, with `restart: unless-stopped` in Compose.
- Tailscale with Funnel enabled. On macOS, Funnel needs the App Store or Standalone version of Tailscale.
- The computer must not sleep (on a Mac: Energy settings → prevent automatic sleeping on power adapter).

**Local webhooks:** `gh webhook forward` or point a dev GitHub App at the Funnel URL.

---

## 14. Running cost (home mode)

| Item | Cost |
|---|---|
| GitHub Pages + Actions | Private repo: Pages needs GitHub Pro (~$4/mo) or higher. Actions minutes on private repos are metered (free quota included). |
| Supabase Free | $0. Pauses after ~1 week of low activity; daily use keeps it awake. |
| Home computer + Tailscale Personal (Funnel) | $0 (electricity aside) |
| Claude | Your existing plan. Custom connectors work on all plans (Free plan: one). |
| *Later, production:* Fly.io ≈ $2–5/mo + Supabase Pro $25/mo | n/a until then |

---

## 15. Risks + resolved questions

| Risk | Mitigation |
|---|---|
| Home server asleep or offline | Boards stay readable (direct Supabase reads). Writes, invites, Claude and GitHub sync pause. Reconcile runs on startup. Prevent sleep. Fly.io when it matters. |
| Supabase OAuth 2.1 server is beta | Header-token fallback (§9) |
| Duet's custom-connector support unverified | Scheduled task does the triage either way |
| GitHub doesn't retry failed webhooks | Reconcile on startup + every 15 min |
| Private repo + Pages needs a paid plan | Upgrade to GitHub Pro, or make the repo public (no secrets live in it) |
| Cross-column drag is fiddly on phones | "Move to…" sheet as the primary mobile action |

**Resolved 2026-11-30:** free `github.io` address · **private** repo, with work tracked in GitHub Issues + milestones · home use only for now · Kit repo syncs through **Issues** (`TASKS.md` migrated separately) · all invitees use Google accounts.

---

## Appendix A: Morning triage prompt (draft)

> Every weekday at ~6:40 AM America/Chicago (the home server must be awake). Use the Gmail, Google Calendar and **Life Kanban** connectors.
> 1. `list_answers` since your last run and act on my answers (move, complete, or update cards).
> 2. Gmail, last 24 h: threads that need a reply, decision, payment, signature or deadline from me. Skip newsletters, receipts and automated notifications. For each one, `upsert_card` in my Life Inbox (`external_ref = gmail:<threadId>`). Title = the action ("Reply to Dana re: invoice"). Body = sender, subject, 1–2 line summary, link. `critical = true` with a reason if the deadline is ≤ 48 h or it's from a key client/partner.
> 3. Calendar, today + tomorrow: events needing prep, travel or an RSVP → `upsert_card` (`gcal:<eventId>`, `due_at` = start).
> 4. Never create duplicates: update existing cards. Never delete anything, send email, or accept or decline invites.
> 5. If unsure whether something matters, create the card and `ask_question` with 2–3 options.
> 6. Finish with a 3-line summary: new critical items, questions waiting on me, and what's due today.
