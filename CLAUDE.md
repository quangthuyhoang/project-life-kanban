# CLAUDE.md: working guide for agents

Life Kanban: a phone-first kanban PWA (Vue) + FastAPI + Supabase. Runs from a home computer for now.

## Read first
1. The GitHub issue you're assigned. It has **Context / Spec / Acceptance criteria / Verify / Out of scope**. Do exactly that scope.
2. `docs/ARCHITECTURE.md`: design, data model, security rules.
3. `docs/ROADMAP.md`: where the issue fits.

## Stack
| Folder | Tech |
|---|---|
| `web/` | Vue 3 `<script setup lang="ts">`, Vite, TypeScript (strict), Pinia (setup stores), Vue Router, Tailwind CSS v4 (`@tailwindcss/vite`), `vite-plugin-pwa`, Vitest + Vue Test Utils, ESLint (flat config) + Prettier. Node 24 LTS (`.nvmrc`), npm. |
| `api/` | Python 3.12, `uv`, FastAPI, SQLAlchemy 2.0 async + asyncpg, pydantic-settings, PyJWT[crypto], httpx. Ruff (lint + format), Pyright, pytest + pytest-asyncio. |
| `supabase/` | Supabase CLI, SQL migrations, pgTAP tests in `supabase/tests/database/`. |

## Non-negotiable rules
- **Reads vs. writes:** the web app *reads* via Supabase (RLS). Every *write* goes through FastAPI `services/`. Clients never get insert/update/delete grants.
- **Schema changes only via a new migration** (`supabase migration new <name>`). Never edit a migration that's on `main`. Every table has RLS enabled.
- **Secrets never committed.** Every env var is documented in the matching `.env.example` and in `docs/SETUP.md`.
- **SQL functions:** `security definer` functions set `search_path = ''` and use schema-qualified names. Revoke `execute` from `public, anon, authenticated` unless clients must call them.
- Steps marked **[human]** need the repo owner (dashboards, secrets, accounts). Don't attempt them; list them in your PR description.

## Code style
- Readable over clever: small functions, descriptive names, early returns.
- Every file starts with a 1–2 line comment/docstring saying what it's for. Comment *why*, not *what*. No commented-out code.
- TypeScript: no `any` (use `unknown` + narrowing). Explicit return types on exported functions.
- Python: type hints everywhere. Pydantic models for request/response. Routers stay thin; logic lives in `services/`.
- Tests sit next to the feature they cover (`web/src/**/*.spec.ts`, `api/tests/`, `supabase/tests/database/`).

## Commands
Run from the repo root. Make targets arrive with the scaffold issue; until then use the raw commands.

| Make | Raw |
|---|---|
| `make setup` | `cd web && npm ci` · `cd api && uv sync` |
| `make dev-db` | `supabase start` |
| `make dev-api` | `cd api && uv run uvicorn app.main:app --reload` |
| `make dev-web` | `cd web && npm run dev` → http://localhost:5173/project-life-kanban/ |
| `make lint` | `cd web && npm run lint` · `cd api && uv run ruff check . && uv run ruff format --check .` |
| `make typecheck` | `cd web && npm run typecheck` · `cd api && uv run pyright` |
| `make test` | `cd web && npm test` · `cd api && uv run pytest` · `supabase test db` |
| `make types` | `scripts/gen-types.sh` |

Local service URLs: API http://127.0.0.1:8000 · Supabase API http://127.0.0.1:54321 · Studio http://127.0.0.1:54323 · local email inbox http://127.0.0.1:54324 · Postgres `postgresql://postgres:postgres@127.0.0.1:54322/postgres`

## Workflow per issue
1. Branch `p<phase>/<issue-number>-<slug>` from `main` (e.g. `p0/12-fastapi-setup`).
2. Implement only the issue's scope. Put anything extra you notice in a PR note or a new issue.
3. Run every command in the issue's **Verify** section, plus `make lint typecheck test` for touched areas.
4. Open a PR: title `<type>: <summary>` (`feat`, `fix`, `chore`, `docs`, `ci`, `test`). Body: `Closes #<n>`, what changed, how you verified it, and any **[human]** follow-ups.
5. If the design needs to change, update `docs/ARCHITECTURE.md` in the same PR and explain why.
