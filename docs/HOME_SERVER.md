# Home server runbook

How to run the API on the home Mac with Docker and expose it with Tailscale Funnel ([ARCHITECTURE §13](ARCHITECTURE.md#13-environments--cicd)). The steps mirror the human checklist in issue [#1](https://github.com/quangthuyhoang/project-life-kanban/issues/1) §4. Run every command from the repo root.

## 1. One-time setup
1. **Docker Desktop:** install it, then turn on *Settings → General → Start Docker Desktop when you sign in*. The Mac has to stay signed in to that user for the API to run.
2. **Tailscale:** install the **App Store** or **Standalone** build (on macOS, Funnel needs one of these) and sign in. In the [admin console](https://login.tailscale.com/admin/dns), turn on **MagicDNS** and **HTTPS Certificates**. If `tailscale` isn't found in Terminal, install the CLI from the Tailscale app's settings.
3. **No sleep:** *System Settings → Battery → Options* (on a desktop Mac, *Energy*): turn on **Prevent automatic sleeping on power adapter when the display is off**.
4. **Clone** the repo, then create the env file:
   ```bash
   cp api/.env.example api/.env
   ```
   Fill it in like this (cloud values are in the Supabase dashboard of the project from #1):

   | Variable | Home value | Notes |
   |---|---|---|
   | `APP_ENV` | `home` | Turns off `/docs`, `/redoc` and `/openapi.json`. |
   | `SUPABASE_URL` | `https://<ref>.supabase.co` | Exactly this: `https`, no trailing slash, no path. It must match the `iss` host of real sign-in tokens. |
   | `SUPABASE_DB_URL` | `postgresql+asyncpg://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres` | Dashboard → **Connect** → **Session pooler** (IPv4). Change the scheme to `postgresql+asyncpg://`, keep port **5432**, and URL-encode special characters in the password. |
   | `CORS_ORIGINS` | `https://quangthuyhoang.github.io` | The origin only: **no path**, no trailing slash. |
   | `SUPABASE_JWT_SECRET` | *(leave empty)* | Local only. Empty means HS256 test tokens are refused. |
   | `JWT_AUDIENCE` | `authenticated` | Keep the default. |

   The password in `SUPABASE_DB_URL` is the same database password stored in the `SUPABASE_DB_PASSWORD` repository secret. If you reset it in the Supabase dashboard, update both, or `/health` turns 503 and DB migrate fails.

   `api/.env` is gitignored. Never commit it or paste it anywhere.

## 2. Start
1. Start the API:
   ```bash
   make home-up
   ```
   It pulls `main`, rebuilds the container, waits up to 60 s for `/health` and prints its JSON, e.g. `{"status":"ok","db":"ok","env":"home",...}`. On a timeout it prints the last 50 log lines; see [Troubleshooting](#5-troubleshooting). It runs plain `docker compose up -d --build api`; `docker-compose.local.yml` is for local development only.
2. Turn on Funnel **once** (it persists across restarts and reboots):
   ```bash
   tailscale funnel --bg 8000
   ```
   The first time, Tailscale may print a link to allow Funnel for your tailnet; open it and approve.
3. Find the public URL with `tailscale funnel status` (it looks like `https://<machine>.<tailnet>.ts.net`). Save it as the `VITE_API_BASE_URL` repository variable (GitHub → Settings → Secrets and variables → Actions → Variables), with no trailing slash. Changing a variable doesn't redeploy the site, so then run Actions → **Web deploy** → **Run workflow** on `main` (see [Deploying the web app](SETUP.md#deploying-the-web-app)).

## 3. Check
1. **From a phone on cellular** (Wi-Fi off, so the request comes from outside your network), open `https://<machine>.<tailnet>.ts.net/health`. Expect `"status":"ok"` and `"env":"home"`.
2. **Funnel sends `X-Forwarded-Proto: https`:**
   ```bash
   curl -sI https://<machine>.<tailnet>.ts.net/health/ | grep -i '^location'
   ```
   The API redirects the trailing slash and builds the redirect from the scheme it was given. Expect `location: https://…/health`. If it says `http://`, the header isn't arriving and absolute URLs the API builds will be wrong; open an issue.
3. **The API can fetch the signing keys** (JWKS). It uses Python's default `urllib` user agent; check once that Supabase accepts it:
   ```bash
   docker compose exec api python -c "import os, urllib.request; print(urllib.request.urlopen(os.environ['SUPABASE_URL'] + '/auth/v1/.well-known/jwks.json', timeout=5).read().decode())"
   ```
   Expect JSON with a `keys` list. A `403` means the user agent is blocked; open an issue.
4. **A signed-in call works** (`/health` alone doesn't test auth). Before you start, the web app must be deployed and the latest **DB migrate** run on `main` must be green (the cloud schema is applied). Sign in on the live site, then in the browser's developer console run `JSON.parse(localStorage.getItem('life-kanban-auth')).access_token` and copy the token. Then, so the token stays out of your shell history, run the block below: paste the token and press Enter (nothing is shown).
   ```bash
   read -rs TOKEN
   curl -sS -H "Authorization: Bearer $TOKEN" https://<machine>.<tailnet>.ts.net/api/me; echo
   unset TOKEN
   ```
   Expect your profile JSON. A 401 or 503 is covered in [Troubleshooting](#5-troubleshooting). The token is a credential: don't paste it into chats, issues or logs.

## 4. Update, logs, stop
- **Update** to the latest `main`: `make home-up` (safe to re-run).
- **Logs:** `docker compose logs -f api`
- **Status:** `docker compose ps`
- **Stop:** `scripts/home-down.sh` (Funnel stays configured and serves errors until you start again).

## 5. Troubleshooting
- **Funnel URL unreachable:** run `tailscale funnel status`. If nothing is listed, run `tailscale funnel --bg 8000`. Check that HTTPS Certificates is on in the admin console and that the Mac is awake and online.
- **`/health` returns 503 or the container shows `unhealthy`:** the API is up but can't reach the database. `docker compose ps` shows `(unhealthy)` while the DB is down, and `restart: unless-stopped` doesn't restart unhealthy containers (the healthcheck allows 6 s per try). Fix the database side and the container turns healthy again by itself within a minute. Common causes: the Supabase Free project was **paused** after a week of low activity (restore it in the dashboard), or a wrong `SUPABASE_DB_URL` (next item).
- **DB connection errors:** use the **Session pooler** URL on port **5432** with the `postgresql+asyncpg://` scheme. The direct `db.<ref>.supabase.co` host is IPv6-only and often unreachable from home networks. Port **6543** is the Transaction pooler; the API then switches to transaction-pooler settings (no prepared-statement cache), which works but isn't the intended setup.
- **401 on every call:** `SUPABASE_URL` must be exactly the project that issues the tokens. `docker compose logs api` shows a WARNING `token issuer does not match expected issuer …; check SUPABASE_URL` when it's wrong. A startup WARNING `APP_ENV=home but SUPABASE_URL host is 127.0.0.1` means `api/.env` still has the local value. After editing `api/.env`, run `make home-up` again.
- **503 on signed-in calls:** a WARNING `JWKS unavailable (…)` in `docker compose logs api` means the API can't fetch Supabase's signing keys. Run the JWKS check in [step 3](#3-check). The app stays signed in and treats the server as unavailable meanwhile.
- **500 on `/api/me` (or the app can't load projects):** the cloud schema isn't applied. Check that the latest DB migrate run on `main` is green; re-run it after fixing its error.
- **CORS errors in the browser console:** `CORS_ORIGINS` must be exactly `https://quangthuyhoang.github.io`, no path and no trailing slash. Run `make home-up` after changing it.
- **`make home-up` stops at `git pull`:** the checkout has local commits or isn't on `main`. Run `git status`, then `git switch main` and resolve the difference; the script never merges or overwrites.

## 6. Security notes
- Only port 8000 is exposed, and only through Funnel: Docker binds it to `127.0.0.1`, so nothing on your network can reach it directly. Don't add router port forwarding.
- Every route requires a Supabase sign-in token, an OAuth token or a valid webhook signature, except `/health`, which reveals only status, environment and version.
- `/docs`, `/redoc` and `/openapi.json` are off when `APP_ENV=home`.
- Requests arrive through the Funnel proxy, so the API trusts forwarded headers. Never use the leftmost `X-Forwarded-For` value for per-IP logic such as rate limits: a client can set it to anything. This includes `request.client.host`, which uvicorn fills from that header because the container trusts forwarded headers from any address (`--forwarded-allow-ips "*"`).
- Secrets live only in `api/.env` on this Mac.

## Rehearse on a dev machine
To try the scripts against local Supabase (`make dev-db`) with the local values from `api/.env.example`, add the local override for that shell only:
```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml make home-up
COMPOSE_FILE=docker-compose.yml:docker-compose.local.yml scripts/home-down.sh
```
Without it, the container looks for the database at its own `127.0.0.1` and `/health` times out. Without Tailscale installed, the Funnel check is skipped.
