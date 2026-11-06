#!/usr/bin/env python3
"""Seed a throwaway agent dir with one parent session that has a subagent run.

Written with json.dumps so the lines are valid by construction — a hand-written
JSONL fixture silently drops entries (pi skips unparseable lines), which is
exactly how the first version of this seeder faked a product bug.

Usage (with a production build already running on 31234):

    scripts/subagent-fixture.py
    UI_SMOKE_BASE=http://127.0.0.1:31234 node scripts/<probe>.mjs

Kept next to `ui-fixture.sh` because the drill-down needs files that script does
not write: a parent transcript carrying a `subagent` toolResult with
`details.runId`, the child session under `<parentBase>/<runId>/run-0/`, and the
artifact meta + output. Promotion into `scripts/ui-smoke.mjs` is the next step
(plan S8) so the browser assertions stop living outside the suite.
"""
import json
import os
import shutil

AGENT = "/tmp/verify-agent"
CWD = "/tmp/verify-cwd"
SESS = os.path.join(AGENT, "sessions", "--tmp-verify-cwd--")
PARENT_ID = "5eed0000-0000-4000-8000-0000000000aa"
RUN_ID = "smoke-run-0001"
STAMP = "2026-11-07T00-00-00-000Z"
PARENT_BASE = f"{STAMP}_{PARENT_ID}"
PARENT = os.path.join(SESS, f"{PARENT_BASE}.jsonl")
ISO = "2026-11-07T00:00:0{}.000Z"
MS = 1794009600000

shutil.rmtree(AGENT, ignore_errors=True)
shutil.rmtree(CWD, ignore_errors=True)
os.makedirs(SESS, exist_ok=True)
os.makedirs(CWD, exist_ok=True)

usage = {"input": 1200, "output": 300, "cacheRead": 0, "cacheWrite": 0, "cost": 0, "turns": 2}
details = {
    "mode": "single",
    "runId": RUN_ID,
    "totalChildUsage": usage,
    "results": [
        {
            "index": 0,
            "agent": "worker",
            "task": "read the changelog",
            "exitCode": 0,
            "usage": usage,
            "model": "deepseek/deepseek-flash:high",
            "progressSummary": {"toolCount": 7, "durationMs": 75000},
            "finalOutput": "CHANGELOG read.",
        }
    ],
}

parent = [
    {"type": "session", "version": 3, "id": PARENT_ID, "timestamp": ISO.format(0), "cwd": CWD},
    {"type": "message", "id": "aaaa0001", "parentId": None, "timestamp": ISO.format(1),
     "message": {"role": "user", "content": "run a subagent"}},
    {"type": "message", "id": "aaaa0002", "parentId": "aaaa0001", "timestamp": ISO.format(2),
     "message": {
         "role": "assistant",
         "content": [{"type": "toolCall", "id": "call_smoke_1", "name": "subagent",
                      "arguments": {"agent": "worker", "task": "read the changelog"}}],
         "api": "openai-completions", "provider": "alpha", "model": "alpha-fast",
         "usage": {"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 2},
         "stopReason": "toolUse", "timestamp": MS,
     }},
    {"type": "message", "id": "aaaa0003", "parentId": "aaaa0002", "timestamp": ISO.format(3),
     "message": {
         "role": "toolResult", "toolCallId": "call_smoke_1", "toolName": "subagent",
         "content": [{"type": "text", "text": "done"}],
         "isError": False, "durationMs": 75000, "timestamp": MS + 100,
         "details": details,
     }},
]

with open(PARENT, "w", encoding="utf-8") as handle:
    for entry in parent:
        handle.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")

# The child session: its header must name the parent FILE, or the route reports no-session.
child_dir = os.path.join(SESS, PARENT_BASE, RUN_ID, "run-0")
os.makedirs(child_dir, exist_ok=True)
child = [
    {"type": "session", "version": 3, "id": "9999aaaa-1111-4000-8000-0000000000bb",
     "timestamp": ISO.format(3), "cwd": CWD, "parentSession": PARENT},
    {"type": "message", "id": "bbbb0001", "parentId": None, "timestamp": ISO.format(4),
     "message": {"role": "user", "content": "read the changelog"}},
    {"type": "message", "id": "bbbb0002", "parentId": "bbbb0001", "timestamp": ISO.format(5),
     "message": {
         "role": "assistant",
         "content": [{"type": "toolCall", "id": "call_child_1", "name": "read",
                      "arguments": {"file_path": "CHANGELOG.md"}}],
         "api": "openai-completions", "provider": "alpha", "model": "alpha-fast",
         "usage": {"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 2},
         "stopReason": "toolUse", "timestamp": MS + 200,
     }},
    {"type": "message", "id": "bbbb0003", "parentId": "bbbb0002", "timestamp": ISO.format(6),
     "message": {"role": "toolResult", "toolCallId": "call_child_1", "toolName": "read",
                 "content": [{"type": "text", "text": "# Changelog\n\n## 0.8.185"}],
                 "isError": False, "timestamp": MS + 300}},
    {"type": "message", "id": "bbbb0004", "parentId": "bbbb0003", "timestamp": ISO.format(7),
     "message": {"role": "assistant", "content": [{"type": "text", "text": "The changelog starts with 0.8.185."}],
                 "api": "openai-completions", "provider": "alpha", "model": "alpha-fast",
                 "usage": {"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 2},
                 "stopReason": "stop", "timestamp": MS + 400}},
]
with open(os.path.join(child_dir, "session.jsonl"), "w", encoding="utf-8") as handle:
    for entry in child:
        handle.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")

artifacts = os.path.join(SESS, "subagent-artifacts")
os.makedirs(artifacts, exist_ok=True)
meta = {
    "runId": RUN_ID, "parentSessionId": PARENT_ID, "agent": "worker",
    "task": "[prompt redacted]", "exitCode": 0, "usage": usage,
    "model": "deepseek/deepseek-flash:high", "durationMs": 75000, "toolCount": 7,
    "timestamp": MS + 500,
}
with open(os.path.join(artifacts, f"{RUN_ID}_worker_0_meta.json"), "w", encoding="utf-8") as handle:
    json.dump(meta, handle, ensure_ascii=False)
with open(os.path.join(artifacts, f"{RUN_ID}_worker_0_output.md"), "w", encoding="utf-8") as handle:
    handle.write("CHANGELOG read.\n\n## summary\n- 0.8.185\n")

# Prove the fixture before anyone starts a browser.
for path in (PARENT, os.path.join(child_dir, "session.jsonl")):
    with open(path, encoding="utf-8") as handle:
        for index, line in enumerate(handle):
            if line.strip():
                json.loads(line)  # raises here, not three steps later
print(f"seeded parent={PARENT_ID} run={RUN_ID} (all JSONL lines parse)")
