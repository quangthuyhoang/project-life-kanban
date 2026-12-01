# Life Kanban: Roadmap

> Status: **Draft v0.4** · 2026-11-30 · Design: [ARCHITECTURE.md](./ARCHITECTURE.md)
> Mode: **home use only**. Not deployed to production yet.

**MVP = Phases 0–4.** Each phase ends with something you can use on your phone.
Size = rough focused-dev days (part-time calendar time will be longer).

| Phase | Goal | Size | Exit test |
|---|---|---|---|
| 0 | Foundations | ~2 d | Sign in with Google on your phone at the github.io URL; empty Projects screen loads; `https://<machine>.<tailnet>.ts.net/health` answers from the home server. |
| 1 | Boards + Today | ~6 d | You run your day from the app by hand for a week. |
| 2 | Sharing + invites | ~3 d | A family member joins a shared project from a texted link, signs in with Google, and moves a card you see update live. |
| 3 | Claude connector | ~4 d | Weekday morning: Gmail/Calendar cards are waiting in your Life Inbox; you answer a "Claude asks" on your phone. |
| 4 | GitHub Issues sync | ~4 d | Move a card → the Kit repo issue's label/state updates in ~5 s, and the reverse works too. |

---

## Phase 0: Foundations
- [ ] Private GitHub repo `project-life-kanban` (Pages on a private repo needs GitHub Pro) with the monorepo layout: `web/`, `api/`, `supabase/`, `scripts/`, `docs/`, `.github/workflows/`
- [ ] Supabase cloud project (Free). Google sign-in provider. **PKCE** flow. Redirect URLs: github.io URL + `http://localhost:5173`.
- [ ] First migration: **all** tables from ARCHITECTURE §5 (members + invites included), `is_member()` + `today_candidates()` functions, RLS policies, `profiles` trigger
- [ ] FastAPI skeleton: config, async DB, Supabase JWT verification, `/health`, Dockerfile + `docker-compose.yml`, OpenAPI → TS type generation
- [ ] Vue skeleton: router (`base: '/project-life-kanban/'`, `404.html` copy), Supabase client, sign-in screen, app shell, Tailwind, PWA manifest, offline banner
- [ ] Home server: Docker Compose (`restart: unless-stopped`), Tailscale Funnel on the API port, sleep disabled, `scripts/home-up.sh`
- [ ] Workflows: `ci.yml`, `web-deploy.yml`, `db-migrate.yml`

## Phase 1: Boards + Today
- [ ] Projects: create from template (Business / Life Inbox / Family), rename, color/icon, archive. Life Inbox auto-created per user.
- [ ] Columns: add / rename / reorder / set category
- [ ] Cards: create, edit (title, notes, due, priority, assignee, critical), move, complete. Optimistic UI + `version` conflict handling.
- [ ] Card sheet (bottom sheet on phone): details, comments, activity
- [ ] Mobile board: snap-scroll columns, in-column drag, **Move to…** sheet. Desktop: full drag-and-drop.
- [ ] Today view: `today_candidates()`, manual ranking, swipe done / tomorrow, progress strip
- [ ] Realtime subscriptions (cards, comments, columns)
- [ ] `card_events` written for every change, plus an activity list per project

## Phase 2: Sharing + invites
- [ ] Share screen: role picker, open link vs. locked-to-email, expiry, max uses
- [ ] Invite links via Web Share API (copy-link fallback on desktop)
- [ ] `/invite/<token>` accept page (Google sign-in → preview → accept)
- [ ] Members list: change role, remove, revoke pending invites
- [ ] Role enforcement in `permissions.py` + RLS tests for each role (viewer can't write, approver gate on Pending approval, private inbox can't be shared)
- [ ] "Visible to N people" confirmation when moving a card into a shared project

## Phase 3: Claude connector
- [ ] Enable Supabase OAuth 2.1 server + dynamic client registration. Build `/oauth/consent` page in Vue.
- [ ] Mount `FastMCP` at `/mcp`. Protected-resource metadata. JWT validation.
- [ ] Tools: `list_projects`, `get_board`, `get_today`, `search_cards`, `upsert_card`, `move_card`, `add_comment`, `ask_question`, `list_answers`, `complete_card`
- [ ] "Claude asks" chip + inline answer / quick-reply buttons in the card sheet and Today view
- [ ] Add the Funnel `/mcp` URL as a custom connector in claude.ai and test from chat, mobile and Claude Code
- [ ] Create the weekday-morning **scheduled task** from ARCHITECTURE Appendix A
- [ ] Verify Claude Duet can use the custom connector (if not, the scheduled task covers triage)
- [ ] *Fallback if OAuth beta blocks us:* personal API token via request header

## Phase 4: GitHub Issues sync
- [ ] Register GitHub App (Issues R/W, Metadata R; events: issues, installation) with the Funnel webhook URL. Install on the Kit repo.
- [ ] `/webhooks/github`: signature check, delivery dedupe, enqueue, fast `202`
- [ ] Project → "Link repo" settings (repo, label map) + initial import of open issues
- [ ] Inbound: issue opened/edited/labeled/closed/reopened → card
- [ ] Outbound: card create/edit/move/complete → issue title/body/labels/state
- [ ] Outbox worker (`SKIP LOCKED`, backoff, failed state) + sync-status badge
- [ ] Reconcile job on startup + every 15 min
- [ ] Loop guards (`origin`, bot sender)

---

## After MVP (backlog)
- **Production:** move API to Fly.io (same Docker image), Supabase Pro, staging environment
- Migrate the Kit repo's `TASKS.md` items into Issues (separate one-time task); optional `TASKS.md` sync mode later
- Web push reminders for critical cards (iOS needs the PWA installed to the home screen)
- Offline edit queue
- Weekly review screen: done vs. planned per project, streaks
- GitHub Projects v2 status field sync
- Email invites sent from the app (needs custom SMTP in Supabase)

## Decisions log
| Date | Decision |
|---|---|
| 2026-11-30 | Supabase (Auth/DB/Realtime/RLS) + FastAPI; Vue PWA on GitHub Pages |
| 2026-11-30 | Claude integration via custom MCP connector; Claude reads Gmail/Calendar with its own connectors |
| 2026-11-30 | Family/friend invites in MVP (link-based, role per project); all invitees use Google sign-in, so no SMTP |
| 2026-11-30 | Free `github.io` address; home use only, so the API runs on a home computer behind Tailscale Funnel (Fly.io later) |
| 2026-11-30 | PWA reads directly from Supabase under RLS so boards stay viewable when the home server sleeps; writes via FastAPI |
| 2026-11-30 | Kit repo syncs through GitHub **Issues** only; `TASKS.md` migrated to Issues separately |
| 2026-11-30 | Private repo; roadmap tracked as GitHub milestones + issues (Phase 0 fully broken into agent-ready sub-issues); `CLAUDE.md` holds agent conventions |
| 2026-11-30 | Schema naming: `board_columns`, `card_events.origin`, `comments.project_id`; DB tests in pgTAP |
