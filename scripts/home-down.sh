#!/usr/bin/env bash
# Stop the API container on the home server; `make home-up` starts it again. Works from any directory.
# The Funnel config stays in place; it just has nothing to proxy to while the API is stopped.
set -euo pipefail

# Assigned separately so set -e aborts if git fails; inside `cd "$(...)"` the failure is ignored.
repo_root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
cd "$repo_root"
docker compose stop api
