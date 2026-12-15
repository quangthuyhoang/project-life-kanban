# Life Kanban

[![CI](https://github.com/quangthuyhoang/project-life-kanban/actions/workflows/ci.yml/badge.svg)](https://github.com/quangthuyhoang/project-life-kanban/actions/workflows/ci.yml)

A phone-first kanban board for every part of life and business. It has project boards, a mixed **Today** list, and integrations that keep cards current on their own:

- **GitHub**: two-way sync with repo Issues
- **Claude**: triages Gmail + Google Calendar into cards and asks you questions through a custom MCP connector
- **Sharing**: invite family, friends, partners and employees to specific projects with roles

## Stack
| Layer | Tech |
|---|---|
| Web (PWA) | Vue 3 · Vite · TypeScript · Pinia · Tailwind, hosted on GitHub Pages |
| API | FastAPI (Python 3.12, uv) in Docker on a home computer via Tailscale Funnel (Fly.io later), incl. MCP server at `/mcp` |
| Data + auth | Supabase (Postgres, RLS, Auth, Realtime, OAuth 2.1 server) |

## Repo layout
```
web/                 Vue PWA
api/                 FastAPI app, MCP server, GitHub sync worker
supabase/migrations/ SQL schema + RLS policies
docs/                ARCHITECTURE.md · ROADMAP.md
.github/workflows/   CI + deploys
```

## Docs
- [Architecture](docs/ARCHITECTURE.md): design, data model, sync, Claude connector, security
- [Roadmap](docs/ROADMAP.md): MVP phases with exit tests
- [Home server](docs/HOME_SERVER.md): run the API on the home computer with Docker and Tailscale Funnel

## Local development
Full setup, prerequisites and environment variables: [docs/SETUP.md](docs/SETUP.md).
Main targets: `make setup` · `make dev-db` · `make dev-api` · `make dev-web` · `make lint typecheck test`.
Run `make` to list them all.
