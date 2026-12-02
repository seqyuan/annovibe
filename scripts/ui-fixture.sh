#!/usr/bin/env bash
# Set up a throwaway agent dir for scripts/ui-smoke.mjs.
#
#   scripts/ui-fixture.sh            # create the fixture (idempotent)
#   PI_CODING_AGENT_DIR=/tmp/ui-test npx next start -p 31234 &
#   npm run smoke:ui
#
# Two fake providers (so the models config has content), two projects with one
# empty chat each (so the sidebar tree has rows), and a one-page PDF in cwd-a
# (`smoke.pdf`) for the two pdf.js assertions in scripts/ui-smoke.mjs. No
# credentials: the smoke never talks to a model.
set -euo pipefail

BASE="${UI_SMOKE_BASE:-http://127.0.0.1:31234}"
ROOT="${UI_FIXTURE_DIR:-/tmp/ui-test}"
# 工作区必须**在 agent 目录外面**：`lib/file-access.ts` 的 `isAgentDirTarget()` 把整个
# agent 目录划成「不是工作区」（auth.json / web-auth.json / models.json 住在里面）。
PROJ="${UI_FIXTURE_PROJECTS:-$ROOT-projects}"

MANY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --many) MANY="${2:-0}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$PROJ/cwd-a" "$PROJ/cwd-b" "${UI_SMOKE_SHOTS:-/tmp/ui-shots}"
printf '# Fixture\n\nA file for the workspace-tab smoke.\n' > "$PROJ/cwd-a/README.md"

# A deterministic one-page PDF for the two browser-only pdf.js paths
# (components/viewers/PdfViewer.tsx -> page.render({ canvas, viewport }) and
# components/ChatInput.tsx -> page.getTextContent()). Anything that is not a
# real, parseable PDF makes both smoke assertions fail, so the file is built
# here instead of being checked in:
#   - standard Type1 font (Helvetica), one line of extractable text;
#   - every xref offset is computed from the actual byte layout below at write
#     time (the `node -e` idea spelled as a heredoc, same as the --many block);
#     a hand-counted offset breaks the parse as soon as a byte moves;
#   - idempotent: rerunning overwrites it. No npm dependency is involved.
node - "$PROJ/cwd-a/smoke.pdf" <<'NODEPDF'
const fs = require("node:fs");
const out = process.argv[2];
const line = "Annovibe PDF smoke";

const objects = {
  1: "<< /Type /Catalog /Pages 2 0 R >>",
  2: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  3: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] " +
     "/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  4: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
};
// 24pt Helvetica at the top-left of the media box: big enough that the canvas
// assertion sees real ink, small enough to stay on one line.
const content = `BT /F1 24 Tf 72 700 Td (${line}) Tj ET\n`;
objects[5] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;

const bytes = (value) => Buffer.byteLength(value, "latin1");
let body = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
const offsets = [];
for (const id of [1, 2, 3, 4, 5]) {
  offsets.push(bytes(body));
  body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
}
const startxref = bytes(body);
let xref = "xref\n0 6\n0000000000 65535 f \n";
for (const offset of offsets) xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
const pdf = `${body}${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;

fs.writeFileSync(out, Buffer.from(pdf, "latin1"));
console.log(`wrote ${out} (${bytes(pdf)} bytes)`);
NODEPDF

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

# A **global** (agent-dir level) skill, so the composer skill-chip smoke has a
# deterministic command that needs no project trust: the trust-free projects above
# have no skills of their own, and the skill list is otherwise whatever this machine
# happens to have installed. `scripts/ui-smoke.mjs` types `/skill:composer-chip-demo`
# literally, so **do not rename it** (or the skill-chip check fails on every host).
mkdir -p "$ROOT/skills/composer-chip-demo"
printf -- '---\nname: composer-chip-demo\ndescription: fixture skill for the composer chip smoke\n---\n\n# composer chip demo\n' \
  > "$ROOT/skills/composer-chip-demo/SKILL.md"

# Third project: it carries `.agents/skills`, one of the resources that make
# `hasTrustRequiringProjectResources()` true. It is deliberately NOT trusted, so
# the ProjectTrustBanner has something to show (tech-debt §3, the last browser
# assertion that was still missing). cwd-a/cwd-b stay trust-free, so this must not
# disturb their `GET /api/models` `projectTrusted` expectations.
mkdir -p "$PROJ/cwd-c/.agents/skills/trust-demo"
printf -- '---\nname: trust-demo\ndescription: fixture skill\n---\n\n# trust demo\n' \
  > "$PROJ/cwd-c/.agents/skills/trust-demo/SKILL.md"
# A trust entry for a *different* cwd keeps trust.json non-empty without trusting
# cwd-c (the store is `{ "<cwd>": true }`).
printf '{"%s":true}\n' "$PROJ/cwd-b" > "$ROOT/trust.json"

for cwd in "$PROJ/cwd-a" "$PROJ/cwd-b" "$PROJ/cwd-c"; do
  curl -sf -m 15 -X POST "$BASE/api/projects" \
    -H 'content-type: application/json' -d "{\"cwd\":\"$cwd\"}" >/dev/null
done

# one empty chat in cwd-a (deferPrompt avoids any model call; cwd-b only
# exercises the project switcher)
existing=$(curl -sf -m 15 "$BASE/api/sessions?cwd=$PROJ/cwd-a" | grep -c '"id"' || true)
if [ "${existing:-0}" -eq 0 ]; then
  curl -sf -m 60 -X POST "$BASE/api/agent/new" -H 'content-type: application/json' \
    -d "{\"cwd\":\"$PROJ/cwd-a\",\"deferPrompt\":true,\"sessionName\":\"fixture cwd-a\"}" >/dev/null
fi

# A conversation with a branch, for the fork / in-session-branch smoke:
#
#   session  -> model_change -> user "branch root" -> assistant "answer A"
#     -> assistant "branch one"   (parentId = "answer A")
#     -> assistant "branch two"   (parentId = "answer A")
#     -> user "fork me"           (parentId = "branch one", last line)
#
# `MessageView` hides "Fork from here" on the first user message, so the
# fork target is the *second* user message (`fork me`, index 3). The two
# assistants share a `parentId`, which is what makes `BranchNavigator` show a
# branch (`hasBranch()` -> `firstNode.children.length > 1`; the linear prefix
# `model_change -> user -> answer A` is contracted by `compress()`). The file
# tip (`fork me`) is the default leaf, so the opening view is branch one; the
# smoke switches to branch two.
#
# Written straight into the session dir in the format `lib/session-reader.ts`
# parses (AGENTS "Pi Session File Format"); no model call, no credentials.
# Idempotent: the file name and the session id are fixed, so rerunning
# overwrites in place. The id must stay a real UUID — `sessionIdFromPath()`
# recovers a fork's `parentSessionId` from the file name with a UUID regex.
python3 - "$ROOT" "$PROJ" <<'PYBRANCH'
import datetime as dt
import json
import os
import sys

root, projects = sys.argv[1], sys.argv[2]
cwd = os.path.join(projects, "cwd-a")
encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
session_dir = os.path.join(root, "sessions", encoded)
os.makedirs(session_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a1"
stamp = dt.datetime(2026, 1, 1, 0, 0, 0, tzinfo=dt.timezone.utc)
iso = stamp.isoformat().replace("+00:00", "Z")

model_entry, user_root, answer_a, branch_one, branch_two, fork_me = (
    "b1a10001", "b1a10002", "b1a10003", "b1a10004", "b1a10005", "b1a10006",
)
ms = int(stamp.timestamp() * 1000)

def assistant(entry_id, parent, text, offset):
    return {
        "type": "message",
        "id": entry_id,
        "parentId": parent,
        "timestamp": iso,
        "message": {
            "role": "assistant",
            "content": [{"type": "text", "text": text}],
            "api": "openai-completions",
            "provider": "alpha",
            "model": "alpha-fast",
            "usage": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0},
            "stopReason": "stop",
            "timestamp": ms + offset,
        },
    }

entries = [
    {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
    {"type": "model_change", "id": model_entry, "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
    {"type": "message", "id": user_root, "parentId": model_entry, "timestamp": iso, "message": {"role": "user", "content": "branch root"}},
    assistant(answer_a, user_root, "answer A", 1000),
    assistant(branch_one, answer_a, "branch one", 2000),
    assistant(branch_two, answer_a, "branch two", 3000),
    {"type": "message", "id": fork_me, "parentId": branch_one, "timestamp": iso, "message": {"role": "user", "content": "fork me"}},
]

# Fixed name => rerunning overwrites (the mtime stays fresh, which keeps the
# session on the first sidebar page). Any stray copy from an older stamp with
# the same id is removed so the id always resolves to exactly one file.
filename = "2026-01-01T00-00-00-000Z_" + session_id + ".jsonl"
path = os.path.join(session_dir, filename)
for name in os.listdir(session_dir):
    if name.endswith("_" + session_id + ".jsonl") and name != filename:
        os.remove(os.path.join(session_dir, name))
with open(path, "w", encoding="utf-8") as handle:
    for entry in entries:
        # Compact separators, like pi's own writer: `countMessageMarkers()`
        # greps the raw head text for `"type":"message"`.
        handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
print(f"wrote branch fixture {path}")
PYBRANCH

# A session whose tool result carries an INLINE base64 image. The server defers
# it (`deferMedia=1` blanks the payload, keeps the block index), so the browser
# must fetch it back from `/api/sessions/<id>/media?kind=image&...` and really
# render it. That end-to-end path had no browser assertion (tech-debt §3).
python3 - "$ROOT" "$PROJ" <<'PYMEDIA'
import datetime as dt
import json
import os
import sys

root, projects = sys.argv[1], sys.argv[2]
cwd = os.path.join(projects, "cwd-a")
encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
session_dir = os.path.join(root, "sessions", encoded)
os.makedirs(session_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a2"
stamp = dt.datetime(2026, 1, 1, 0, 0, 5, tzinfo=dt.timezone.utc)
iso = stamp.isoformat().replace("+00:00", "Z")
ms = int(stamp.timestamp() * 1000)

# 1x1 transparent PNG: small, decodable, and nothing rewrites it.
PNG = ("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
       "+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
TOOL_CALL_ID = "call-media-smoke"

entries = [
    {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
    {"type": "model_change", "id": "b1a20001", "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
    {"type": "message", "id": "b1a20002", "parentId": "b1a20001", "timestamp": iso,
     "message": {"role": "user", "content": "show me the screenshot"}},
    {"type": "message", "id": "b1a20003", "parentId": "b1a20002", "timestamp": iso,
     "message": {
         "role": "assistant",
         "content": [{"type": "toolCall", "id": TOOL_CALL_ID, "name": "screenshot", "arguments": {}}],
         "api": "openai-completions", "provider": "alpha", "model": "alpha-fast",
         "usage": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0},
         "stopReason": "toolUse", "timestamp": ms,
     }},
    {"type": "message", "id": "b1a20004", "parentId": "b1a20003", "timestamp": iso,
     "message": {
         "role": "toolResult",
         "toolCallId": TOOL_CALL_ID,
         "toolName": "screenshot",
         "content": [
             {"type": "text", "text": "captured one frame"},
             {"type": "image", "mimeType": "image/png", "data": PNG},
         ],
         "timestamp": ms + 100,
     }},
]

filename = "2026-01-01T00-00-05-000Z_" + session_id + ".jsonl"
path = os.path.join(session_dir, filename)
for name in os.listdir(session_dir):
    if name.endswith("_" + session_id + ".jsonl") and name != filename:
        os.remove(os.path.join(session_dir, name))
with open(path, "w", encoding="utf-8") as handle:
    for entry in entries:
        handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
print(f"wrote deferred-media fixture {path}")
PYMEDIA

# A session that never got a prompt: metadata + `custom_message` only. It is what
# produced the literal "(no messages)" label in the sidebar and the top bar
# (103 of 614 real sessions were unnamed for one of three reasons). The UI must
# show a neutral label instead.
python3 - "$ROOT" "$PROJ" <<'PYUNTITLED'
import datetime as dt
import json
import os
import sys

root, projects = sys.argv[1], sys.argv[2]
cwd = os.path.join(projects, "cwd-a")
encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
session_dir = os.path.join(root, "sessions", encoded)
os.makedirs(session_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a3"
stamp = dt.datetime(2026, 1, 1, 0, 0, 9, tzinfo=dt.timezone.utc)
iso = stamp.isoformat().replace("+00:00", "Z")

entries = [
    {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
    {"type": "model_change", "id": "b1a30001", "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
    {"type": "custom_message", "id": "b1a30002", "parentId": "b1a30001", "timestamp": iso,
     "customType": "model-selection", "content": "switched model", "display": True},
]

filename = "2026-01-01T00-00-09-000Z_" + session_id + ".jsonl"
path = os.path.join(session_dir, filename)
for name in os.listdir(session_dir):
    if name.endswith("_" + session_id + ".jsonl") and name != filename:
        os.remove(os.path.join(session_dir, name))
with open(path, "w", encoding="utf-8") as handle:
    for entry in entries:
        handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
print(f"wrote untitled-session fixture {path}")
PYUNTITLED

# A session whose first prompt sits PAST the 5 KB head window, because a large
# custom_message comes first. This is the case that silently produced
# "(no messages)" for 15 real sessions (33 more had the prompt line truncated by
# the same window). The bounded retry in lib/session-reader.ts must recover it.
python3 - "$ROOT" "$PROJ" <<'PYBEYOND'
import datetime as dt
import json
import os
import sys

root, projects = sys.argv[1], sys.argv[2]
cwd = os.path.join(projects, "cwd-a")
encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
session_dir = os.path.join(root, "sessions", encoded)
os.makedirs(session_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a4"
stamp = dt.datetime(2026, 1, 1, 0, 0, 12, tzinfo=dt.timezone.utc)
iso = stamp.isoformat().replace("+00:00", "Z")

entries = [
    {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
    {"type": "model_change", "id": "b1a40001", "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
    # ~8 KB of filler: pushes the user message past SESSION_LIST_HEAD_BYTES (5 KB).
    {"type": "custom_message", "id": "b1a40002", "parentId": "b1a40001", "timestamp": iso,
     "customType": "subagent-notify", "content": "padding " + ("x" * 8000), "display": True},
    {"type": "message", "id": "b1a40003", "parentId": "b1a40002", "timestamp": iso,
     "message": {"role": "user", "content": "recovered prompt title"}},
]

filename = "2026-01-01T00-00-12-000Z_" + session_id + ".jsonl"
path = os.path.join(session_dir, filename)
for name in os.listdir(session_dir):
    if name.endswith("_" + session_id + ".jsonl") and name != filename:
        os.remove(os.path.join(session_dir, name))
with open(path, "w", encoding="utf-8") as handle:
    for entry in entries:
        handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
print(f"wrote beyond-head-window fixture {path}")
PYBEYOND

# Session meta for the b1a4 fixture: a scheduler-created (`createdBy: "automation"`)
# chat session. `scripts/ui-smoke.mjs` asserts the sidebar clock marker on this row
# and its absence on b1a5 (untrusted-project, no meta file at all). The meta store
# rejects/`manual`-folds anything outside the closed set, so this file is also the
# fixture half of "the marker survives a rename".
python3 - "$ROOT" "$PROJ" <<'PYAUTOMATIONMETA'
import datetime as dt
import json
import os
import sys

root = sys.argv[1]
meta_dir = os.path.join(root, "session-meta")
os.makedirs(meta_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a4"
stamp = dt.datetime(2026, 1, 1, 0, 0, 12, tzinfo=dt.timezone.utc)
meta = {
    "sessionKind": "chat",
    "createdBy": "automation",
    # NOT `[]`: an empty loadout means "the user turned every tool off", which is a fact
    # this fixture session never established. Any future check that opens b1a4 and looks
    # at its tools would read that lie.
    "lastToolNames": ["read"],
    "createdAt": stamp.isoformat().replace("+00:00", "Z"),
}
path = os.path.join(meta_dir, session_id + ".json")
with open(path, "w", encoding="utf-8") as handle:
    json.dump(meta, handle)
print(f"wrote automation session meta {path}")
PYAUTOMATIONMETA

# A transcript widget that calls `window.__widgetSendMessage(...)` **on load**, with no
# user gesture anywhere. The bridge is `sandbox="allow-scripts"` + srcdoc, so its origin
# is opaque (`e.origin === "null"`) and an origin check cannot tell it apart from a
# trusted frame — the only thing standing between a model-authored widget and a prompt
# the user never typed is what the host does with the message. `ui-smoke.mjs` asserts
# the composer is filled and no prompt is sent.
python3 - "$ROOT" "$PROJ" <<'PYWIDGET'
import datetime as dt
import json
import os
import sys

root, projects = sys.argv[1], sys.argv[2]
cwd = os.path.join(projects, "cwd-a")
encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
session_dir = os.path.join(root, "sessions", encoded)
os.makedirs(session_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a7"
stamp = dt.datetime(2026, 1, 1, 0, 0, 18, tzinfo=dt.timezone.utc)
iso = stamp.isoformat().replace("+00:00", "Z")
ms = int(stamp.timestamp() * 1000)

widget_code = (
    '<div style="padding:12px;font-family:var(--font-mono);">widget bridge probe</div>'
    "<script>window.__widgetSendMessage('widget bridge probe text');</script>"
)
fence = "```show-widget\n" + json.dumps(
    {"title": "Bridge probe", "widget_code": widget_code}, separators=(",", ":")
) + "\n```"

entries = [
    {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
    {"type": "model_change", "id": "b1a70001", "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
    {"type": "message", "id": "b1a70002", "parentId": "b1a70001", "timestamp": iso,
     "message": {"role": "user", "content": "render the probe widget"}},
    {"type": "message", "id": "b1a70003", "parentId": "b1a70002", "timestamp": iso,
     "message": {
         "role": "assistant",
         "content": [{"type": "text", "text": fence}],
         "api": "openai-completions", "provider": "alpha", "model": "alpha-fast",
         "usage": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0},
         "stopReason": "stop", "timestamp": ms,
     }},
]

filename = "2026-01-01T00-00-18-000Z_" + session_id + ".jsonl"
path = os.path.join(session_dir, filename)
for name in os.listdir(session_dir):
    if name.endswith("_" + session_id + ".jsonl") and name != filename:
        os.remove(os.path.join(session_dir, name))
with open(path, "w", encoding="utf-8") as handle:
    for entry in entries:
        handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
print(f"wrote widget-bridge fixture {path}")
PYWIDGET

# The meta mapping is cached in-process (`loadAllSessionMeta()` → `cachedAllMeta`) and only
# an *in-app* write invalidates it. This script writes the file from outside, and it has
# already hit `/api/sessions` above (line ~127) at a moment when `session-meta/` did not
# exist yet — that call cached `{}` for the rest of the process. Without the forced
# rescan below, `SessionInfo.createdBy` stays undefined for every later list request and
# the sidebar marker is invisible: green locally (meta present before the first list) and
# RED in CI (`rm -rf` → start → fixture → smoke). One request buys determinism.
curl -sf "$BASE/api/sessions?cwd=$PROJ/cwd-a&force=1" >/dev/null || true

# A session in the untrusted project (cwd-c), so the banner has a cwd to report.
python3 - "$ROOT" "$PROJ" <<'PYTRUST'
import datetime as dt
import json
import os
import sys

root, projects = sys.argv[1], sys.argv[2]
cwd = os.path.join(projects, "cwd-c")
encoded = "--" + cwd.lstrip("/").replace("/", "-").replace(":", "-") + "--"
session_dir = os.path.join(root, "sessions", encoded)
os.makedirs(session_dir, exist_ok=True)

session_id = "5eed0000-0000-4000-8000-00000000b1a5"
stamp = dt.datetime(2026, 1, 1, 0, 0, 15, tzinfo=dt.timezone.utc)
iso = stamp.isoformat().replace("+00:00", "Z")

entries = [
    {"type": "session", "version": 3, "id": session_id, "timestamp": iso, "cwd": cwd},
    {"type": "model_change", "id": "b1a50001", "parentId": None, "timestamp": iso, "provider": "alpha", "modelId": "alpha-fast"},
    {"type": "message", "id": "b1a50002", "parentId": "b1a50001", "timestamp": iso,
     "message": {"role": "user", "content": "untrusted project question"}},
]

filename = "2026-01-01T00-00-15-000Z_" + session_id + ".jsonl"
path = os.path.join(session_dir, filename)
for name in os.listdir(session_dir):
    if name.endswith("_" + session_id + ".jsonl") and name != filename:
        os.remove(os.path.join(session_dir, name))
with open(path, "w", encoding="utf-8") as handle:
    for entry in entries:
        handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
print(f"wrote untrusted-project fixture {path}")
PYTRUST

# A session whose `subagent` toolResult carries `details.runId`, plus the child
# session and its artifact meta / output on disk. `scripts/ui-smoke.mjs` asserts
# the run drill-down against it: the panel fetches nothing while closed, opens
# with one list request, asks for `view=timeline` once (never `view=full`) and
# re-reads nothing when switching back from `view=output`.
#
# `scripts/subagent-fixture.py` is the only place those files are written: it
# `json.dumps()`es every line and re-parses the result, because a hand-written
# JSONL with one missing bracket is *silently skipped* by pi (that is how the
# first version of this seeder faked a product bug). It replaces only its own
# files, so rerunning stays idempotent without touching the rest of the fixture.
#
# The encoded directory name is derived, not hard-coded: the paged smoke seeds the
# same fixture into `$ROOT=/tmp/ui-test-many`, whose workspace directory is
# `--tmp-ui-test-many-projects-cwd-a--` (`$PROJ`, see
# `.github/workflows/release-preflight.yml`).
SUBAGENT_SESSION_ID="5eed0000-0000-4000-8000-00000000b1a6"
SUBAGENT_CWD="$PROJ/cwd-a"
SUBAGENT_ENCODED="${SUBAGENT_CWD#/}"
SUBAGENT_ENCODED="${SUBAGENT_ENCODED//\//-}"
SUBAGENT_ENCODED="${SUBAGENT_ENCODED//:/-}"
python3 "$(dirname "$0")/subagent-fixture.py" \
  --agent-dir "$ROOT" \
  --cwd "$SUBAGENT_CWD" \
  --cwd-dir-name "--${SUBAGENT_ENCODED}--" \
  --session-id "$SUBAGENT_SESSION_ID"

if [ "$MANY" -gt 0 ]; then
  # Minimal legal sessions for the scale benchmark and the "Load more" smoke:
  # header + model_change + one user message, spread over cwd-a and many-1..4
  # (every fifth goes to cwd-a). Run with UI_SMOKE_MANY=1 for the paging checks.
  python3 - "$ROOT" "$PROJ" "$MANY" <<'PYMANY'
import datetime as dt
import json
import os
import sys
import uuid

root, projects, count = sys.argv[1], sys.argv[2], int(sys.argv[3])
# Spread across five cwds (200 each at N=1000) so a cold per-cwd scan matches
# the real sidebar. Every fifth session goes to cwd-a, which is the project the
# paging smoke selects.
primary = os.path.join(projects, "cwd-a")
spread = [os.path.join(projects, f"many-{i}") for i in range(1, 5)]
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

echo "fixture ready at $ROOT (agent) / $PROJ (projects cwd-a, cwd-b, cwd-c[untrusted])"
