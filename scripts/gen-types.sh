#!/usr/bin/env bash
# Regenerate the committed TypeScript types: API schema from FastAPI, DB types from local Supabase.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Fail early, before touching any file, if the database types can't be generated.
if ! supabase status >/dev/null 2>&1; then
  echo "error: local Supabase isn't running: run \`make dev-db\` first" >&2
  exit 1
fi

(cd api && uv run python -m scripts.export_openapi)
(cd web && npx --no-install openapi-typescript ../api/openapi.json -o src/api/schema.d.ts &&
  npx --no-install prettier --write src/api/schema.d.ts >/dev/null)

# Write to a temp file and move it into place so a failed run never truncates the committed file.
# The CLI prints version banners and warnings on stderr, so stdout is the generated file only.
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
# Format with the lockfile-pinned prettier so output doesn't depend on the CLI version's whitespace.
supabase gen types typescript --schema public |
  (cd web && npx --no-install prettier --stdin-filepath src/api/database.types.ts) >"$tmp"
chmod 644 "$tmp"
mv "$tmp" web/src/api/database.types.ts

echo "Generated api/openapi.json, web/src/api/schema.d.ts and web/src/api/database.types.ts"
