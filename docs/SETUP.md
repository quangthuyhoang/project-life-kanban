# Setup

How to get Life Kanban running locally, and where every environment variable lives.

## Prerequisites
- **Node 24** via [nvm](https://github.com/nvm-sh/nvm): run `nvm install && nvm use` in the repo root (reads `.nvmrc`)
- **Python 3.12** and [uv](https://docs.astral.sh/uv/)
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (local Supabase and the API container)
- [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started)
- [GitHub CLI](https://cli.github.com/) (`gh`)

## Quick start
Run from the repo root, each long-running command in its own terminal:

```bash
make setup     # install web + api dependencies
make dev-db    # start local Supabase (Docker must be running)
make dev-api   # API on http://127.0.0.1:8000
make dev-web   # web app on http://localhost:5173/project-life-kanban/
```

Before opening a PR: `make lint typecheck test`. After changing an API schema or a migration, run `make types` (needs `make dev-db` running) and commit the output. The output is formatted with the repo's prettier, but its content tracks the Supabase CLI version: use Supabase CLI 3.5.x (CI pins the same version). Run `make` to list every target.

CI (`.github/workflows/ci.yml`) runs the same commands as `make lint typecheck test`, plus a build of the web app and a check that `make types` leaves no diff. It pins Supabase CLI 3.5.0. The API job has no Supabase, so db-marked tests skip there; the `db` job runs them against the started stack with `uv run pytest -m db --require-db`, which fails instead of skipping when the database or its keys are unavailable. Use the same flag locally to confirm none skip.

**[human]** Protect `main` by requiring the status checks `changes`, `web`, `api`, `types-fresh` and `db`. Heavy jobs skip on unrelated PRs (a skipped job counts as passing) and run anyway if `changes` fails.

## Local database
The local Supabase stack runs in Docker and is configured in `supabase/config.toml`.

- `make dev-db` starts it, `make stop-db` stops it. The first start pulls images and can take several minutes.
- `supabase status` prints the API URL, the publishable (anon) key and the JWT secret. These are local-only defaults: copy them into your `.env` files, never into committed files.
- Studio: http://127.0.0.1:54323 · local email inbox: http://127.0.0.1:54324
- Sign in locally: enter any email on the sign-in page, then open the magic link from the local inbox. No Google credentials are needed; Google sign-in is production only.
- `supabase db reset` rebuilds the database from migrations plus `supabase/seed.sql`.

## Database changes
Migrations are the only way the cloud schema changes. `.github/workflows/db-migrate.yml` applies them.

1. **Write the migration:** `supabase migration new <name>`, then edit the new file in `supabase/migrations/`. Never edit a migration that is already on `main`; fix it with a new one.
2. **Test locally:** `supabase db reset && supabase test db`.
3. **Regenerate types:** `make types`, and commit the result with the migration. CI fails the PR if they're stale.
4. **Open a PR.** The **DB migrate / plan** job runs `supabase db push --remote --dry-run` against the cloud project and writes the migrations it would apply to the run's **Summary** page.
5. **Merge.** On `main`, the **DB migrate / apply** job runs `supabase db push --remote --yes`, then runs `scripts/check-db-privileges.sh` (`supabase/checks/privileges.sql`, read-only). CI's `db` job runs the same check against the local database on every PR, so a broken check fails before merge. The check fails the run if `anon` can execute any `public` function, if `anon` or `authenticated` holds a write grant on a `public` table, or if a `public` table has RLS off. Re-running the job when nothing is pending changes nothing. To run it by hand: Actions → **DB migrate** → **Run workflow** on `main`.

The workflow reads the **repository** secrets `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` and `SUPABASE_PROJECT_ID` (issue #1). Store them as repository secrets, not `home` environment secrets: the PR plan job doesn't use the environment. Until they're set, both jobs stop at "Fail if a secret is missing". PRs from forks get no secrets, so their plan job stops there too. The apply job runs in the `home` environment; to require approval before each apply, add required reviewers to it (Settings → Environments → `home`). As a second guard, the owner should also restrict the `home` environment's deployment branches to `main` (Settings → Environments → `home` → Deployment branches).

If the apply step fails, the log names the migration that failed. A migration that fails to apply is not recorded in the cloud's migration history, so it stays pending and runs first again on the next push; a newer migration cannot route around it. If the cause is on the cloud side, fix that and re-run the job. Changing the failed migration itself means editing a file already on `main`, which the rules forbid, so ask the owner first (this is an open decision). Fix forward with a new migration only when a migration applied but was wrong. If only the privilege check fails, write a migration that revokes the grant it names.

## Run the API in Docker
```bash
cp api/.env.example api/.env   # leave SUPABASE_DB_URL at 127.0.0.1: `make dev-api` and pytest read the same file
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build api
curl localhost:8000/health
docker compose -f docker-compose.yml -f docker-compose.local.yml down
```
Locally, `docker-compose.local.yml` overrides `SUPABASE_DB_URL` with `host.docker.internal:54322` for the container only. On the home server use plain `docker compose up -d --build` with the cloud URLs in `api/.env`.

The port is bound to `127.0.0.1` only. `host.docker.internal` works on Docker Desktop; on Linux add `extra_hosts: ["host.docker.internal:host-gateway"]` to the override or use the Session pooler URL.

Against *local* Supabase the container covers `/health` only: inside it `SUPABASE_URL=http://127.0.0.1:54321` points at the container itself, and changing it to `host.docker.internal` would break the JWT issuer check (local tokens carry `iss=http://127.0.0.1:54321/auth/v1`). Use `make dev-api` to test authenticated endpoints locally. On the home server both URLs are the cloud Supabase URLs, so Docker works fully there.

## PWA icons and install check
The icons in `web/public/` (`pwa-*.png`, `maskable-icon-512x512.png`, `apple-touch-icon-180x180.png`, `favicon.ico`) are generated from `web/public/logo.svg` and committed; CI does not regenerate them. After editing the logo, run `cd web && npm run generate-pwa-assets` and commit the result. The brand colours live in `web/pwa-theme.ts` (manifest, `theme-color` meta, icon background); keep them in sync with `--color-accent` in `web/src/styles.css`.

The service worker caches only the app shell (no API or Supabase responses) and is not active under `npm run dev`. To test it: `cd web && npm run build && npm run preview`, then open http://localhost:4173/project-life-kanban/ and use DevTools > Application (Manifest, Service Workers).

## Environment variables
Every variable is also listed in the matching `.env.example`. Never commit real values.

| Variable | Where | Example | Notes |
|---|---|---|---|
| `APP_ENV` | `api/.env` | `local` | `local`, `home` or `prod`. `/docs` is served only when `local`. |
| `CORS_ORIGINS` | `api/.env` | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173` | Comma-separated allowed browser origins (4173 is `npm run preview`). Home: the github.io origin. |
| `SUPABASE_URL` | `api/.env` | `http://127.0.0.1:54321` | Supabase API URL. Must match the token issuer host exactly (local: `127.0.0.1`, not `localhost`). |
| `SUPABASE_DB_URL` | `api/.env` | `postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres` | Home uses the Supabase Session pooler URL with the `postgresql+asyncpg://` scheme. |
| `SUPABASE_JWT_SECRET` | `api/.env` | *(empty)* | Local only: the `JWT secret` from `supabase status`, used to mint HS256 test tokens. Leave empty on the home server (HS256 is then refused). Real sign-ins use ES256 via JWKS and need no secret. |
| `JWT_AUDIENCE` | `api/.env` | `authenticated` | Expected JWT audience. |
| `VITE_SUPABASE_URL` | `web/.env.local` | `http://127.0.0.1:54321` | Supabase API URL (local from `supabase status`; cloud project URL in production) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `web/.env.local` | `sb_publishable_...` | Publishable key (or legacy anon key) from `supabase status`. Safe for the browser. |
| `VITE_API_BASE_URL` | `web/.env.local` | `http://127.0.0.1:8000` | FastAPI base URL that all writes go through |

## Deploying the web app
`.github/workflows/web-deploy.yml` builds `web/` and deploys it to GitHub Pages at https://quangthuyhoang.github.io/project-life-kanban/.

- **Deploy:** merge a PR that touches `web/**` (or the workflow) into `main`, or run it by hand: Actions → **Web deploy** → **Run workflow** on `main`.
- **Build config:** the build reads three **repository variables**. Use variables, not secrets: the values are compiled into the public bundle. Change them under Settings → Secrets and variables → Actions → **Variables**, then run the workflow by hand. Changing a variable doesn't trigger a deploy by itself.

  | Variable | Value |
  |---|---|
  | `VITE_SUPABASE_URL` | `https://<ref>.supabase.co` |
  | `VITE_SUPABASE_PUBLISHABLE_KEY` | The cloud project's publishable key (`sb_publishable_...`) |
  | `VITE_API_BASE_URL` | The Funnel URL, `https://<machine>.<tailnet>.ts.net`, no trailing slash ([`HOME_SERVER.md`](HOME_SERVER.md)) |

  The first step fails the run if any of them is empty, or if a URL doesn't start with `https://`, since the site is served over https and browsers block http calls from it.
- **Deep links** such as `/project-life-kanban/settings` work because the build copies `index.html` to `404.html`.
- **Updates:** an installed app picks up the new version through its update prompt.
- **Pages source** must be **GitHub Actions** (Settings → Pages), and Google sign-in needs `https://quangthuyhoang.github.io/project-life-kanban/**` in the Supabase Auth redirect URLs (issue #1).

## Cloud setup
Accounts, keys and repo settings (Supabase project, Google OAuth client, GitHub secrets, Pages, Tailscale) are a human checklist: see issue [#1](https://github.com/quangthuyhoang/project-life-kanban/issues/1).

**[human]** Live updates need **Allow public access** (public channels) turned on in the Supabase project's Realtime settings: the app uses `postgres_changes` on public channels, and row-level security decides what each user receives. With it off the app still works, but open screens don't update by themselves; they refresh when you return to them.

**[human]** Keep **Confirm email** on (Supabase → Authentication → Providers → Email) in the cloud project. Invites locked to an email trust the address in the sign-in token, and with it off anyone could sign up under somebody else's address and join through their invite. (The local stack has it off, for magic links.)

## Home server
Running the API from a home computer with Docker and Tailscale Funnel: see [`docs/HOME_SERVER.md`](HOME_SERVER.md).
