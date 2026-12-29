#!/usr/bin/env bash
# Runs supabase/checks/privileges.sql read-only and fails on any violation. Extra args go to `supabase db query`
# (the cloud deploy passes --remote; with none it checks the local stack). Works from any directory.
set -euo pipefail

repo_root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
cd "$repo_root"

violations="$(supabase db query "$@" --read-only --agent no --output-format json \
  -f supabase/checks/privileges.sql)"
# Fail closed: empty output or `null` would otherwise count as zero violations.
if ! jq -e 'type == "array"' <<<"$violations" >/dev/null; then
  echo "::error title=Privilege check failed::unexpected output from supabase db query"
  echo "$violations"
  exit 1
fi
count="$(jq length <<<"$violations")"
if ((count > 0)); then
  echo "::error title=Privilege check failed::$count violation(s); see the log."
  jq -r '.[] | "\(.problem) \(.target)"' <<<"$violations"
  exit 1
fi
echo "Privilege check passed: anon executes no public function; anon and authenticated have no write grants; authenticated can read every table with a read policy; neither can read invite token hashes or membership replica ids; RLS is on for every public table."
