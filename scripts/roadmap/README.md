# scripts/roadmap

Seeds the GitHub roadmap: labels, milestones and issues (with sub-issues).

- `issues/*.md`: one spec per issue. Front matter holds `key`, `title`, `labels`, `milestone` (`P0`–`P4`, `POST`) and an optional `parent` (epic key). Bodies may reference other issues as `{{KEY}}`; the script turns these into `#N`.
- `create_issues.py OWNER/REPO [--dry-run]`: validates the specs, then creates everything via `gh api`. Idempotent; state lives in `issue_map_<owner>_<repo>.json` (gitignored).

Once issues exist, GitHub is the source of truth. To plan a later phase, copy the Phase 0 format (Context / Spec / Acceptance criteria / Verify / Out of scope), add new spec files with new keys, and re-run the script.
