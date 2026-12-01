# Handoff → Claude Code CLI

> From: claude.ai planning session · 2026-12-01 · Owner: Quang Hoang
> Repo: https://github.com/quangthuyhoang/project-life-kanban (private, currently **empty**)
> Local: `~/dev/project-life-kanban` (this folder, **not yet a git repo**)

## TL;DR for Claude Code
Paste this as your first message in `claude` from this folder:

> Read `HANDOFF.md` and `CLAUDE.md`. Do Steps 1–3: init git, push to the GitHub repo, then create the roadmap issues with `scripts/roadmap/create_issues.py`. Report the key → issue-number mapping when done.

---

## Where things stand

**Done (in this folder):**
| File | What it is |
|---|---|
| `docs/ARCHITECTURE.md` | Full MVP design: stack, data model, sync, Claude MCP connector, security, CI/CD, costs, risks |
| `docs/ROADMAP.md` | Phases 0–4 with exit tests + decisions log |
| `CLAUDE.md` | Conventions every agent follows (stack, rules, commands, branch/PR workflow) |
| `README.md`, `.gitignore` | Basics |
| `scripts/roadmap/issues/*.md` | 30 issue specs (1 human checklist, 6 Phase 0 epics, 19 Phase 0 subtasks, 4 Phase 1–4 tracking epics) |
| `scripts/roadmap/create_issues.py` | Creates labels, 6 milestones, all issues, and sub-issue links. Idempotent. Tested against a mock `gh`. |

**Not done yet:** git init + first push, creating the GitHub issues, all code.

**Key decisions (details in docs):**
- Vue 3 PWA on GitHub Pages · FastAPI in Docker on a **home computer** behind **Tailscale Funnel** · Supabase cloud (Auth/Postgres/RLS/Realtime)
- Reads go straight to Supabase under RLS; **all writes go through FastAPI**
- MVP = boards + Today view, invites (Google sign-in, link-based), Claude MCP connector (Gmail/Calendar triage), GitHub **Issues** two-way sync for the Kit repo
- Home use only for now; Fly.io + Supabase Pro later

---

## Step 1: Check GitHub CLI auth
```bash
gh auth status
```
Must show **quangthuyhoang** as the active account. If `averageAZNguy` is active: `gh auth switch -u quangthuyhoang`, or `gh auth login`.

## Step 2: Init git and push
```bash
cd ~/dev/project-life-kanban
git init -b main
git add -A
git commit -m "docs: architecture, roadmap, agent guide and roadmap issue seeds"
git remote add origin https://github.com/quangthuyhoang/project-life-kanban.git
git push -u origin main
```

## Step 3: Create the roadmap on GitHub
```bash
python3 scripts/roadmap/create_issues.py quangthuyhoang/project-life-kanban --dry-run   # validates specs
python3 scripts/roadmap/create_issues.py quangthuyhoang/project-life-kanban
```
- Creates **18 labels**, **6 milestones** (Phase 0–4 + Post-MVP) and **30 issues**, then links 19 subtasks under their epics as GitHub sub-issues.
- Safe to re-run; progress is saved in `scripts/roadmap/issue_map_*.json` (gitignored).
- If the sub-issue step warns, the issues are still fine: each body also names its epic and dependencies.

**Expected numbers** (empty repo; the script prints the real mapping):

| # | Key | Issue |
|---|---|---|
| 1 | H0 | **[Human]** Phase 0 setup: accounts, keys and settings |
| 2 | E1 | [Epic] Repo scaffold & dev tooling |
| 3 | T1.1 | Root scaffold: Makefile, editor config, setup docs |
| 4 | E2 | [Epic] Database |
| 5–9 | T2.1–T2.5 | Supabase init → core schema → signup trigger → RLS → `today_candidates()` |
| 10 | E3 | [Epic] API skeleton |
| 11–15 | T3.1–T3.5 | FastAPI setup → DB layer → JWT auth + `/api/me` → Docker → type generation |
| 16 | E4 | [Epic] Web app skeleton |
| 17–20 | T4.1–T4.4 | Vue scaffold → Google sign-in → app shell + offline banner → PWA |
| 21–22 | E5, T5.1 | Home server scripts + runbook |
| 23–26 | E6, T6.1–T6.3 | CI → Pages deploy → DB migrations |
| 27–30 | P1–P4 | Phase 1–4 tracking epics (break down before starting) |

## Step 4: Build Phase 0 with Sonnet
In Claude Code, switch to Sonnet with `/model` (medium effort is enough; the issues carry the detail). Per issue:

> Read `CLAUDE.md`, then implement GitHub issue #N (`gh issue view N`). Follow its Spec exactly, stay in scope, run every command in its **Verify** section, and open a PR with `gh pr create` whose body says `Closes #N`.

**Order and parallel lanes** (numbers assume the table above):
1. **#3** first (scaffold). Everything depends on it.
2. Then three lanes in parallel (separate worktrees, e.g. `git worktree add ../plk-db -b p0/5-supabase-init`):
   - **DB:** #5 → #6 → #7 → #8 → #9
   - **API:** #11 → #12 (needs #6) → #13 → #14
   - **Web:** #17 → #18 (needs #5)
3. Then **#15** (types) → **#19** (app shell) → **#20** (PWA)
4. **#22** (home server) after #14 · **#24** (CI) after #9, #15, #17
5. **#25** (Pages deploy) and **#26** (DB migrate) after **#1** is done
6. Review each PR yourself before merging; agents shouldn't merge their own PRs.

**You (human): issue #1** can be done any time and is needed before #25/#26 and the home server. It covers the Supabase project, the Google OAuth client, repo variables/secrets, Pages source, Tailscale, and Docker Desktop.

**Phase 0 exit test:** sign in with Google on your phone at `https://quangthuyhoang.github.io/project-life-kanban/`; Projects shows **Life Inbox**; `https://<machine>.<tailnet>.ts.net/health` returns ok.

---

## Open items / caveats
- **GitHub Pages + private repo** requires GitHub Pro or higher. Upgrade, or make the repo public before #25.
- **claude.ai's GitHub connector** is linked to `averageAZNguy`, which can't see this repo. Fine for Claude Code (it uses your local `gh`/git). Re-link it to `quangthuyhoang` only if you want claude.ai/cloud sessions to work on the repo.
- Phase 3 risks: Supabase OAuth 2.1 server is beta (header-token fallback planned); Claude Duet's custom-connector support is unverified (a scheduled task covers triage either way).
- The claude.ai Project "Personalize Project Dashboard" holds copies of `docs/ARCHITECTURE.md` and `docs/ROADMAP.md`. **The repo is now the source of truth;** re-sync the Project if the docs change materially.
- After the issues exist, edit work items **in GitHub**, not in `scripts/roadmap/issues/`. Keep those files as the template for breaking down Phases 1–4.
