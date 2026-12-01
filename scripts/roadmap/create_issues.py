"""Create the roadmap in GitHub: labels, milestones and issues (with sub-issues).

Reads issue specs from ./issues/*.md (front matter: key, title, labels, milestone, parent).
`{{KEY}}` placeholders in bodies become real issue numbers (#N).

Usage:
  python3 scripts/roadmap/create_issues.py OWNER/REPO            # create everything
  python3 scripts/roadmap/create_issues.py OWNER/REPO --dry-run  # parse + validate only

Needs the GitHub CLI (`gh auth status` must show an account with push access).
Safe to re-run: existing labels, milestones and issues (matched by name/title) are reused.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ISSUES_DIR = HERE / "issues"

LABELS = {
    "phase:0": ("c2e0c6", "Phase 0 · Foundations"),
    "phase:1": ("a2d2a6", "Phase 1 · Boards + Today"),
    "phase:2": ("7fc387", "Phase 2 · Sharing + invites"),
    "phase:3": ("5bb468", "Phase 3 · Claude connector"),
    "phase:4": ("38a549", "Phase 4 · GitHub Issues sync"),
    "phase:post-mvp": ("d4c5f9", "After MVP"),
    "type:epic": ("5319e7", "Feature / epic grouping sub-issues"),
    "type:task": ("1d76db", "Implementable subtask"),
    "type:human": ("d93f0b", "Needs the repo owner (accounts, secrets, dashboards)"),
    "area:web": ("0e8a16", "Vue PWA"),
    "area:api": ("fbca04", "FastAPI"),
    "area:db": ("006b75", "Supabase / Postgres"),
    "area:infra": ("555555", "Tooling, Docker, home server"),
    "area:ci": ("bfd4f2", "GitHub Actions"),
    "size:S": ("ededed", "About half a day"),
    "size:M": ("cfd3d7", "About 1 day"),
    "size:L": ("b0b7bd", "More than 1 day: consider splitting"),
    "agent:ready": ("7057ff", "Specified well enough for an agent to implement"),
}

MILESTONES = {
    "P0": ("Phase 0 · Foundations",
           "Exit test: sign in with Google on your phone at the github.io URL; empty Projects "
           "screen loads; the home server /health answers through Tailscale Funnel.\n\n"
           "Suggested order: T1.1 first, then three parallel lanes (DB: T2.x · API: T3.1–3.4 · "
           "Web: T4.1–4.2), then T3.5 → T4.3 → T4.4, home server T5.1, CI T6.x."),
    "P1": ("Phase 1 · Boards + Today", "Exit test: you run your day from the app by hand for a week."),
    "P2": ("Phase 2 · Sharing + invites",
           "Exit test: a family member joins from a texted link and moves a card you see live."),
    "P3": ("Phase 3 · Claude connector",
           "Exit test: weekday-morning Gmail/Calendar cards wait in your Life Inbox; you answer "
           "a 'Claude asks' on your phone."),
    "P4": ("Phase 4 · GitHub Issues sync",
           "Exit test: moving a card updates the Kit repo issue in about 5 s, and the reverse."),
    "POST": ("Post-MVP", "Backlog after the MVP: production hosting, push, offline edits, etc."),
}

PLACEHOLDER = re.compile(r"\{\{([A-Z0-9.]+)\}\}")


def gh(method: str, path: str, payload: dict | None = None) -> dict:
    """Call the GitHub REST API through the gh CLI and return the parsed JSON."""
    cmd = ["gh", "api", "-X", method, path, "-H", "Accept: application/vnd.github+json"]
    if payload is not None:
        cmd += ["--input", "-"]
    res = subprocess.run(cmd, input=json.dumps(payload) if payload is not None else None,
                         capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"{method} {path} failed: {res.stdout or res.stderr}")
    return json.loads(res.stdout) if res.stdout.strip() else {}


def gh_list(path: str) -> list[dict]:
    """GET every page of a list endpoint (one JSON object per output line via --jq)."""
    res = subprocess.run(["gh", "api", "--paginate", path, "--jq", ".[]"],
                         capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"GET {path} failed: {res.stdout or res.stderr}")
    return [json.loads(line) for line in res.stdout.splitlines() if line.strip()]


def parse(path: Path) -> dict:
    """Split a spec file into front-matter fields + markdown body."""
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", path.read_text(encoding="utf-8"), re.S)
    if not m:
        raise ValueError(f"No front matter in {path}")
    meta: dict = {}
    for line in m.group(1).splitlines():
        key, value = line.split(":", 1)
        meta[key.strip()] = value.strip().strip('"')
    meta["labels"] = [x.strip() for x in meta["labels"].split(",")]
    meta["body"] = m.group(2).strip() + "\n"
    return meta


def validate(specs: list[dict]) -> None:
    keys = {s["key"] for s in specs}
    problems = []
    for s in specs:
        problems += [f"{s['key']}: unknown ref {k}" for k in PLACEHOLDER.findall(s["body"]) if k not in keys]
        problems += [f"{s['key']}: unknown label {lab}" for lab in s["labels"] if lab not in LABELS]
        if s["milestone"] not in MILESTONES:
            problems.append(f"{s['key']}: unknown milestone {s['milestone']}")
        if s.get("parent") and s["parent"] not in keys:
            problems.append(f"{s['key']}: unknown parent {s['parent']}")
    if problems:
        raise SystemExit("Spec problems:\n  " + "\n  ".join(problems))


def main() -> None:
    if len(sys.argv) < 2 or "/" not in sys.argv[1]:
        raise SystemExit(__doc__)
    repo, dry_run = sys.argv[1], "--dry-run" in sys.argv
    state_file = HERE / f"issue_map_{repo.replace('/', '_')}.json"
    state: dict = json.loads(state_file.read_text()) if state_file.exists() else {}

    specs = [parse(p) for p in sorted(ISSUES_DIR.glob("*.md"))]
    validate(specs)
    print(f"{len(specs)} issue specs OK")
    if dry_run:
        for s in specs:
            print(f"  {s['key']:5} {s['milestone']:4} parent={s.get('parent', '-'):4} {s['title']}")
        return

    existing_labels = {lab["name"] for lab in gh_list(f"repos/{repo}/labels?per_page=100")}
    for name, (color, desc) in LABELS.items():
        if name not in existing_labels:
            gh("POST", f"repos/{repo}/labels", {"name": name, "color": color, "description": desc})
    print("labels ok")

    ms = {m["title"]: m["number"] for m in gh_list(f"repos/{repo}/milestones?state=all&per_page=100")}
    ms_num = {}
    for key, (title, desc) in MILESTONES.items():
        if title not in ms:
            ms[title] = gh("POST", f"repos/{repo}/milestones", {"title": title, "description": desc})["number"]
        ms_num[key] = ms[title]
    print("milestones ok")

    # Pass 1: create issues (placeholder body) so every key has a number.
    by_title = {i["title"]: i for i in gh_list(f"repos/{repo}/issues?state=all&per_page=100")}
    for s in specs:
        if s["key"] in state:
            continue
        issue = by_title.get(s["title"]) or gh("POST", f"repos/{repo}/issues", {
            "title": s["title"], "body": "_(linking…)_", "labels": s["labels"],
            "milestone": ms_num[s["milestone"]],
        })
        state[s["key"]] = {"number": issue["number"], "id": issue["id"]}
        state_file.write_text(json.dumps(state, indent=2))
        print(f"  #{issue['number']:<3} {s['title']}")

    # Pass 2: real bodies with {{KEY}} → #N.
    def resolve(body: str) -> str:
        return PLACEHOLDER.sub(lambda m: f"#{state[m.group(1)]['number']}", body)

    for s in specs:
        gh("PATCH", f"repos/{repo}/issues/{state[s['key']]['number']}", {"body": resolve(s["body"])})
    print("bodies ok")

    # Pass 3: attach sub-issues to their epics.
    for s in specs:
        if not s.get("parent"):
            continue
        parent_no, child_id = state[s["parent"]]["number"], state[s["key"]]["id"]
        try:
            gh("POST", f"repos/{repo}/issues/{parent_no}/sub_issues", {"sub_issue_id": child_id})
        except RuntimeError as err:
            if "already" not in str(err).lower() and "duplicate" not in str(err).lower():
                print("  sub-issue warning:", err)
    print("sub-issues ok")
    print("\nKey → issue:", ", ".join(f"{k} #{v['number']}" for k, v in state.items()))


if __name__ == "__main__":
    main()
