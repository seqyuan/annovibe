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

# one empty chat per project (deferPrompt avoids any model call)
existing=$(curl -sf -m 15 "$BASE/api/sessions?cwd=$ROOT/cwd-a" | grep -c '"id"' || true)
if [ "${existing:-0}" -eq 0 ]; then
  curl -sf -m 60 -X POST "$BASE/api/agent/new" -H 'content-type: application/json' \
    -d "{\"cwd\":\"$ROOT/cwd-a\",\"deferPrompt\":true,\"sessionName\":\"fixture cwd-a\"}" >/dev/null
fi

echo "fixture ready at $ROOT (projects cwd-a, cwd-b)"
