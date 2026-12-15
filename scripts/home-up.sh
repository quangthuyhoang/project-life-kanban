#!/usr/bin/env bash
# Start or update the API on the home server: pull, rebuild the container, wait for /health.
# Safe to re-run; see docs/HOME_SERVER.md. Works from any directory.
set -euo pipefail

HEALTH_URL="http://127.0.0.1:8000/health"
HEALTH_TIMEOUT_SECONDS=60
FUNNEL_PORT=8000

# Assigned separately so set -e aborts if git fails; inside `cd "$(...)"` the failure is ignored.
repo_root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
cd "$repo_root"

if [[ ! -f api/.env ]]; then
  echo "error: api/.env is missing. Create it, then fill in the home values:" >&2
  echo "  cp api/.env.example api/.env" >&2
  echo "See docs/HOME_SERVER.md (step 1) for what goes in each variable." >&2
  exit 1
fi

# The home server runs plain docker-compose.yml; an override is only for rehearsing locally.
if [[ -n "${COMPOSE_FILE:-}" ]]; then
  echo "note: COMPOSE_FILE=${COMPOSE_FILE} is set; unset it on the home server."
fi

echo "==> git pull --ff-only"
git pull --ff-only

echo "==> docker compose up -d --build api"
docker compose up -d --build api

echo "==> Waiting up to ${HEALTH_TIMEOUT_SECONDS}s for ${HEALTH_URL}"
deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
until health_json="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null)"; do
  if ((SECONDS >= deadline)); then
    echo "error: the API did not report healthy within ${HEALTH_TIMEOUT_SECONDS}s." >&2
    echo "Last 50 log lines (see Troubleshooting in docs/HOME_SERVER.md):" >&2
    docker compose logs --tail 50 api >&2
    exit 1
  fi
  sleep 2
done
echo "$health_json"

if ! command -v tailscale >/dev/null 2>&1; then
  echo "tailscale CLI not on PATH; skipping the Funnel check."
  exit 0
fi

# Funnel problems never fail the script: the API itself is up at this point.
echo "==> tailscale funnel status"
if ! funnel_json="$(tailscale funnel status --json 2>/dev/null)"; then
  echo "warning: could not read the Funnel status (is Tailscale running and signed in?)"
  echo "Once it is, check with \`tailscale funnel status\`. If nothing is listed, run:"
  echo "  tailscale funnel --bg ${FUNNEL_PORT}"
  exit 0
fi
tailscale funnel status || true
# A configured Funnel shows up as an "AllowFunnel" entry in the serve config JSON.
if ! grep -q '"AllowFunnel"' <<<"$funnel_json"; then
  echo "No Funnel is configured. Run this once (it persists across restarts):"
  echo "  tailscale funnel --bg ${FUNNEL_PORT}"
fi
