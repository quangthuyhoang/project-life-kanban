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
- Tests sit next to the feature they cover (`web/src/**/*.spec.ts`, `api/tests/`, `supabase/tests/database/`).

### TypeScript (`web/`)
- The compiler runs in `strict` mode with `noUncheckedIndexedAccess`. Code must pass `vue-tsc` and ESLint with no `@ts-ignore`. If a type error is truly unavoidable, use `@ts-expect-error` with a reason.
- No `any`. Use `unknown` and narrow it with type guards. Avoid `as` casts and non-null `!`; narrow instead. `as const` and `satisfies` are fine.
- Treat everything from outside as `unknown` until checked: API and Supabase responses that aren't typed by the generators, route params, `localStorage`, `postMessage`.
- No TypeScript `enum` or `namespace` (`erasableSyntaxOnly` forbids them). Use string-literal unions, or an `as const` object plus a derived type.
- Model state as discriminated unions (`{ status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; data: T }`), not loose boolean flags. Make `switch` statements exhaustive with a `never` check.
- Mark data that shouldn't change as `readonly`, and update store state immutably.
- Explicit return types on exported functions. Use `import type` for type-only imports, and the `@/` alias instead of `../../` paths.
- Always handle promises: `await` them or `.catch` them. No floating promises.
- Naming: `camelCase` for values and functions, `PascalCase` for types and components, `UPPER_SNAKE` for module constants, and `is`/`has`/`can` prefixes for booleans.

### Front-end (Vue)
- **Components:** `<script setup lang="ts">` with type-based `defineProps<…>()` / `defineEmits<…>()` and `defineModel` for `v-model`. Use multi-word PascalCase names. Props go down and events go up; never mutate a prop. Split a component when it passes ~200 lines or does two jobs.
- **Views vs. components:** views (`views/`) talk to stores and routing. Components (`components/`) take props and emit events, and don't fetch data themselves.
- **State:** server data lives in Pinia setup stores (`stores/`), and short-lived UI state stays in the component. Derive values with `computed` instead of copying them with watchers. Use `storeToRefs` when destructuring a store.
- **Data path:** reads come from the Supabase client inside stores. Writes go *only* through `api/client.ts` to FastAPI, never through Supabase `insert`/`update`/`delete`. Update the UI optimistically, roll back on failure, and show a clear message on a `version` conflict.
- **Composables** (`composables/useXxx.ts`) return refs. Clean up what they start (Realtime channels, listeners, timers) in `onScopeDispose`.
- **Templates:** every `v-for` gets a stable `:key` (an id, never the index). Don't put `v-if` and `v-for` on the same element. Move logic beyond a simple expression into a `computed`.
- **Every data screen handles four states:** loading, empty, error and offline (read-only).
- **Styling:** Tailwind utilities, mobile-first (base classes for the phone, `md:`/`lg:` for larger screens), with `dark:` variants. Shared colors and spacing go in `@theme` in `styles.css`, with no hex values scattered around. Use inline `style` only for truly dynamic values like a project's color. When a class list repeats, make a component instead of using `@apply`.
- **Accessibility:**
  - Use semantic elements (`<button>` for actions, never a clickable `<div>`), and give every input a label and every icon-only button an `aria-label`.
  - Tap targets are at least 44px. Contrast meets WCAG AA. Never show state with color alone.
  - Respect `prefers-reduced-motion`.
  - Bottom sheets and dialogs trap focus, close on Esc and return focus when they close.
- **Performance:** lazy-load every route except the first screen (`component: () => import(…)`). Avoid `deep` watchers on large objects.
- **Security:** never use `v-html` on user or Claude content. Render card Markdown through a sanitizing renderer. Read env vars only through `config.ts`, and only `VITE_` public values belong there. Let supabase-js manage the session; don't store tokens yourself.
- **Tests (Vitest + Vue Test Utils):** test what the user sees and what the component emits, not its internals. Find elements by text, role or label. Mock at the boundary (`api/client.ts`, the Supabase client), not deep inside stores.

### Python (`api/`)
- Follow PEP 8 as enforced by Ruff (line length 100, rules `E F I B UP SIM ASYNC`). Code must pass Ruff and Pyright with no `# noqa` / `# type: ignore` unless a comment says why.
- Type hints on every function signature and module-level value, using modern syntax: `list[str]`, `X | None`, `Annotated`. Avoid `Any`; use `object`, a `Protocol` or a `TypedDict` instead.
- Docstrings (PEP 257) on every public module, class and function in `app/`: one line saying what it does, plus details only when they aren't obvious. In tests, the test name is the documentation.
- Pydantic models for every request/response body and for external payloads (GitHub webhooks, MCP tool input). Validate at the edge and pass typed objects inward, not raw dicts.
- Layers: routers handle HTTP only (parse, call a service, map the result to a response). Business logic lives in `services/`. DB access goes through SQLAlchemy models in `models/`. Inject dependencies (session, settings, current user) with FastAPI `Depends`. No module-level globals other than constants.
- Async all the way: never call blocking I/O (`requests`, `time.sleep`, sync DB drivers) from async code. Use `httpx.AsyncClient` and `async with` for sessions and clients.
- Use context managers for every resource (sessions, transactions, files, clients).
- Errors: raise specific exceptions. No bare `except:` or `except Exception: pass`. Services raise domain errors and routers map them to `HTTPException`. Never leak internals or secrets in error messages.
- Log with `logging.getLogger(__name__)` and %-style arguments (`log.info("moved card %s", card_id)`), never `print`. Don't log tokens, emails or card bodies.
- Settings come only from `get_settings()` in `app/config.py`. Don't read `os.environ` anywhere else.
- Prefer the standard library and existing dependencies; ask in the PR before adding a new package. Add packages with `uv add`, never by hand-editing the lockfile.
- Tests: pytest with plain `assert`; share fixtures through `conftest.py`. Each test checks one behavior and is named for it (`test_move_card_rejects_stale_version`).

### DRY: one source of truth
- **Schema:** the database schema lives only in migrations. TypeScript DB types and API types are *generated* (`make types`), never hand-written or copied.
- **Enums and constants:** define each one once and import it everywhere. Values that mirror a Postgres enum (roles, column categories, card sources) come from the generated types or a single module that a test checks against the DB.
- **Rules that must hold everywhere** (permissions, validation limits like title length) live in one function per layer: `permissions.py` in the API and RLS helpers in SQL. Don't re-implement them inline.
- **Shared code:** in the web app, shared stateful logic goes in `composables/`, pure helpers (date and timezone formatting, position midpoints) go in `lib/`, and repeated UI becomes a component (e.g. one `BottomSheet` used by both the card sheet and "Move to…"). API code shared across services goes in a shared module under `app/`. SQL helpers become functions.
- **One HTTP client:** all FastAPI calls go through `api/client.ts`, which handles the auth header, error mapping and `version` conflicts. Don't call `fetch` anywhere else.
- **Rule of three:** extract shared code when the same logic appears a third time, or a second time if it's a security or data-integrity rule. Two similar-looking blocks that change for different reasons are not duplication. Prefer a little repetition over the wrong abstraction.
- **Tests:** build test data with shared fixtures or factories, not copy-pasted setup.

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
