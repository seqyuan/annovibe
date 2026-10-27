#!/usr/bin/env bash
# Set up a throwaway agent dir for scripts/ui-smoke.mjs.
#
#   scripts/ui-fixture.sh            # create the fixture (idempotent)
#   PI_CODING_AGENT_DIR=/tmp/ui-test npx next start -p 31234 &
#   npm run smoke:ui
#
# Two fake providers (so the models config has content), two projects with one
# empty chat each (so the sidebar tree has rows). No credentials: the smoke
# never talks to a model.
set -euo pipefail

BASE="${UI_SMOKE_BASE:-http://127.0.0.1:31234}"
ROOT="${UI_FIXTURE_DIR:-/tmp/ui-test}"

MANY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --many) MANY="${2:-0}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$ROOT/cwd-a" "$ROOT/cwd-b" "${UI_SMOKE_SHOTS:-/tmp/ui-shots}"
printf '# Fixture\n\nA file for the workspace-tab smoke.\n' > "$ROOT/cwd-a/README.md"

cat > "$ROOT/models.json" <<'JSON'
{
  "providers": {
    "alpha": {
      "api": "openai-completions",
      "baseUrl": "https://example.invalid/v1",
      "apiKey": "fixture-a",
      "models": [
        { "id": "alpha-fast", "name": "Alpha Fast" },
        { "id": "alpha-pro", "name": "Alpha Pro" }
      ]
    },
    "beta": {
      "api": "openai-completions",
      "baseUrl": "https://example.invalid/v1",
      "apiKey": "fixture-b",
      "models": [{ "id": "beta-1", "name": "Beta One" }]
    }
  }
}
JSON

if ! curl -sf -m 5 "$BASE/api/auth/status" >/dev/null; then
  echo "server not reachable at $BASE — start it first:" >&2
  echo "  PI_CODING_AGENT_DIR=$ROOT npx next start -p ${BASE##*:}" >&2
  exit 1
fi

for cwd in "$ROOT/cwd-a" "$ROOT/cwd-b"; do
  curl -sf -m 15 -X POST "$BASE/api/projects" \
    -H 'content-type: application/json' -d "{\"cwd\":\"$cwd\"}" >/dev/null
done

# one empty chat in cwd-a (deferPrompt avoids any model call; cwd-b only
# exercises the project switcher)
existing=$(curl -sf -m 15 "$BASE/api/sessions?cwd=$ROOT/cwd-a" | grep -c '"id"' || true)
if [ "${existing:-0}" -eq 0 ]; then
  curl -sf -m 60 -X POST "$BASE/api/agent/new" -H 'content-type: application/json' \
    -d "{\"cwd\":\"$ROOT/cwd-a\",\"deferPrompt\":true,\"sessionName\":\"fixture cwd-a\"}" >/dev/null
fi

if [ "$MANY" -gt 0 ]; then
  # Minimal legal sessions for the scale benchmark and the "Load more" smoke:
  # header + model_change + one user message, spread over cwd-a and many-1..4
  # (every fifth goes to cwd-a). Run with UI_SMOKE_MANY=1 for the paging checks.
  python3 - "$ROOT" "$MANY" <<'PYMANY'
import datetime as dt
import json
import os
import sys
import uuid

root, count = sys.argv[1], int(sys.argv[2])
# Spread across five cwds (200 each at N=1000) so a cold per-cwd scan matches
# the real sidebar. Every fifth session goes to cwd-a, which is the project the
# paging smoke selects.
primary = os.path.join(root, "cwd-a")
spread = [os.path.join(root, f"many-{i}") for i in range(1, 5)]
base = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)
for i in range(count):
    cwd = primary if i % 5 == 0 else spread[(i - 1) % len(spread)]
    encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
    session_dir = os.path.join(root, "sessions", encoded)
    os.makedirs(session_dir, exist_ok=True)
    session_id = str(uuid.uuid4())
    stamp = base - dt.timedelta(seconds=i)
    iso = stamp.isoformat().replace("+00:00", "Z")
    filename = stamp.strftime("%Y-%m-%dT%H-%M-%S-") + f"{stamp.microsecond // 1000:03d}Z_{session_id}.jsonl"
    entries = [
        {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
        {"type": "model_change", "id": uuid.uuid4().hex[:8], "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
        {"type": "message", "id": uuid.uuid4().hex[:8], "parentId": None, "timestamp": iso, "message": {"role": "user", "content": f"bench session {i}"}},
    ]
    path = os.path.join(session_dir, filename)
    with open(path, "w", encoding="utf-8") as handle:
        for entry in entries:
            handle.write(json.dumps(entry) + "\n")
    # `modified` is the file mtime; backdate it so the named fixture session
    # (created just now) stays on the first page.
    mtime = stamp.timestamp()
    os.utime(path, (mtime, mtime))
print(f"created {count} sessions in {cwd}")
PYMANY
fi

echo "fixture ready at $ROOT (projects cwd-a, cwd-b)"
