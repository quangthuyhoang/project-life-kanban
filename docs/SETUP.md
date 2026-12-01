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

Before opening a PR: `make lint typecheck test`. After schema or API changes: `make types`. Run `make` to list every target.

## Environment variables
Every variable is also listed in the matching `.env.example`. Never commit real values.

| Variable | Where | Example | Notes |
|---|---|---|---|
| `VITE_SUPABASE_URL` | `web/.env.local` | `http://127.0.0.1:54321` | Supabase API URL (local from `supabase status`; cloud project URL in production) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `web/.env.local` | `sb_publishable_...` | Publishable key (or legacy anon key) from `supabase status`. Safe for the browser. |
| `VITE_API_BASE_URL` | `web/.env.local` | `http://127.0.0.1:8000` | FastAPI base URL that all writes go through |

## Cloud setup
Accounts, keys and repo settings (Supabase project, Google OAuth client, GitHub secrets, Pages, Tailscale) are a human checklist: see issue [#1](https://github.com/quangthuyhoang/project-life-kanban/issues/1).

## Home server
Running the API from a home computer with Docker and Tailscale Funnel: see [`docs/HOME_SERVER.md`](HOME_SERVER.md).
