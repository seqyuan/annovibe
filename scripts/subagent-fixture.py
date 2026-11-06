#!/usr/bin/env python3
"""Seed one parent session that has a subagent run, plus its disk artifacts.

Written with `json.dumps` so the lines are valid by construction — a hand-written
JSONL fixture silently drops entries (pi skips unparseable lines), which is
exactly how the first version of this seeder faked a product bug. The last step
re-parses every line it wrote for the same reason: a broken fixture must fail
here, not three assertions later inside a browser.

Called by `scripts/ui-fixture.sh` (which passes the real agent dir), and usable
standalone for a manual probe:

    scripts/subagent-fixture.py --agent-dir /tmp/verify-agent --cwd /tmp/verify-cwd
    UI_SMOKE_BASE=http://127.0.0.1:31234 node scripts/<probe>.mjs

What it writes, relative to `<agent-dir>/sessions/<cwd-dir-name>/`:

    <stamp>_<session-id>.jsonl                     parent transcript (`subagent` toolResult)
    <stamp>_<session-id>/<run-id>/run-0/session.jsonl   child session (child's `parentSession`)
    subagent-artifacts/<run-id>_worker_0_meta.json      disk meta (usage / model / exitCode)
    subagent-artifacts/<run-id>_worker_0_output.md      the artifact the 输出 tab reads

Idempotent, and deliberately non-destructive: only the files this run owns are
replaced (this session's `.jsonl`, its run subtree, its `<run-id>_*` artifacts).
The agent dir is shared with everything else `ui-fixture.sh` seeds, so a blanket
`rmtree()` of it would delete the rest of the fixture.
"""
import argparse
import json
import os
import shutil
import sys

DEFAULT_AGENT_DIR = "/tmp/verify-agent"
DEFAULT_CWD = "/tmp/verify-cwd"
# The probe's ids. `ui-fixture.sh` overrides all three so its parent session is a
# real session of the fixture project (and does not collide with b1a1–b1a5).
DEFAULT_SESSION_ID = "5eed0000-0000-4000-8000-0000000000aa"
DEFAULT_CWD_DIR_NAME = "--tmp-verify-cwd--"

RUN_ID = "smoke-run-0001"
STAMP = "2026-11-07T00-00-00-000Z"
CHILD_SESSION_ID = "9999aaaa-1111-4000-8000-0000000000bb"
ARTIFACTS_DIR_NAME = "subagent-artifacts"
ISO = "2026-11-07T00:00:0{}.000Z"
MS = 1794009600000


def normalize_argv(argv):
    """Glue `--cwd-dir-name <value>` into one token.

    Every value of this option starts with `--` (pi encodes a cwd as
    `--<path-with-slashes-as-dashes>--`), and argparse refuses to read a token
    that starts with `-` as a value — `--cwd-dir-name --tmp-x-cwd-a--` fails with
    "expected one argument". Normalising here keeps the natural spelling working
    for a human as well as for `scripts/ui-fixture.sh`.
    """
    out = []
    index = 0
    while index < len(argv):
        token = argv[index]
        if token == "--cwd-dir-name" and index + 1 < len(argv):
            out.append(f"--cwd-dir-name={argv[index + 1]}")
            index += 2
            continue
        out.append(token)
        index += 1
    return out


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Seed one parent session with a subagent run (valid JSONL by construction).",
    )
    parser.add_argument("--agent-dir", default=DEFAULT_AGENT_DIR,
                        help=f"PI_CODING_AGENT_DIR to write into (default {DEFAULT_AGENT_DIR})")
    parser.add_argument("--cwd", default=DEFAULT_CWD,
                        help=f"session cwd recorded in both headers (default {DEFAULT_CWD})")
    parser.add_argument("--session-id", default=DEFAULT_SESSION_ID,
                        help=f"parent session uuid (default {DEFAULT_SESSION_ID})")
    parser.add_argument("--cwd-dir-name", default=DEFAULT_CWD_DIR_NAME,
                        help="encoded session directory under sessions/ "
                             f"(default {DEFAULT_CWD_DIR_NAME})")
    parser.add_argument("--print-session-id", action="store_true", dest="print_session_id",
                        help="print `subagent_session_id=<uuid>` as the final stdout line")
    return parser.parse_args(normalize_argv(sys.argv[1:] if argv is None else list(argv)))


def main(argv=None):
    args = parse_args(argv)
    agent_dir = args.agent_dir
    cwd = args.cwd
    session_id = args.session_id

    session_dir = os.path.join(agent_dir, "sessions", args.cwd_dir_name)
    os.makedirs(session_dir, exist_ok=True)
    os.makedirs(cwd, exist_ok=True)

    parent_base = f"{STAMP}_{session_id}"
    parent = os.path.join(session_dir, f"{parent_base}.jsonl")
    child_dir = os.path.join(session_dir, parent_base, RUN_ID, "run-0")
    artifacts = os.path.join(session_dir, ARTIFACTS_DIR_NAME)

    # Own-output cleanup: a rerun must not leave a second file under this id (the
    # id would resolve to whichever copy a directory scan reached first), and the
    # run subtree is ours alone. Sibling sessions and their artifacts stay.
    for name in os.listdir(session_dir):
        if name.endswith("_" + session_id + ".jsonl") and name != f"{parent_base}.jsonl":
            os.remove(os.path.join(session_dir, name))
    shutil.rmtree(os.path.join(session_dir, parent_base), ignore_errors=True)
    if os.path.isdir(artifacts):
        for name in os.listdir(artifacts):
            if name.startswith(RUN_ID + "_"):
                os.remove(os.path.join(artifacts, name))
    os.makedirs(child_dir, exist_ok=True)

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

    parent_entries = [
        {"type": "session", "version": 3, "id": session_id, "timestamp": ISO.format(0), "cwd": cwd},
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

    # The child session: its header must name the parent FILE, or the drill-down
    # route reports `no-session` and the timeline stays empty.
    child_entries = [
        {"type": "session", "version": 3, "id": CHILD_SESSION_ID,
         "timestamp": ISO.format(3), "cwd": cwd, "parentSession": parent},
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
         "message": {"role": "assistant",
                     "content": [{"type": "text", "text": "The changelog starts with 0.8.185."}],
                     "api": "openai-completions", "provider": "alpha", "model": "alpha-fast",
                     "usage": {"input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 2},
                     "stopReason": "stop", "timestamp": MS + 400}},
    ]

    child_path = os.path.join(child_dir, "session.jsonl")
    for path, entries in ((parent, parent_entries), (child_path, child_entries)):
        with open(path, "w", encoding="utf-8") as handle:
            for entry in entries:
                # Compact separators, like pi's own writer.
                handle.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")

    os.makedirs(artifacts, exist_ok=True)
    meta = {
        "runId": RUN_ID, "parentSessionId": session_id, "agent": "worker",
        "task": "[prompt redacted]", "exitCode": 0, "usage": usage,
        "model": "deepseek/deepseek-flash:high", "durationMs": 75000, "toolCount": 7,
        "timestamp": MS + 500,
    }
    with open(os.path.join(artifacts, f"{RUN_ID}_worker_0_meta.json"), "w", encoding="utf-8") as handle:
        json.dump(meta, handle, ensure_ascii=False)
    with open(os.path.join(artifacts, f"{RUN_ID}_worker_0_output.md"), "w", encoding="utf-8") as handle:
        handle.write("CHANGELOG read.\n\n## summary\n- 0.8.185\n")

    # Prove the fixture before anyone starts a browser: a line that does not parse
    # is skipped by pi at read time (no error, no entry, no message).
    line_count = 0
    for path in (parent, child_path):
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if line.strip():
                    json.loads(line)  # raises here, not three steps later
                    line_count += 1
    # Same guarantee for the meta: `readArtifactMetas()` skips a file it cannot
    # parse, and the row would then quietly lose its usage / model / exitCode.
    with open(os.path.join(artifacts, f"{RUN_ID}_worker_0_meta.json"), encoding="utf-8") as handle:
        json.load(handle)

    print(
        f"seeded parent={session_id} run={RUN_ID} cwd={cwd} in {session_dir} "
        f"({line_count} JSONL lines, all parse)"
    )
    if args.print_session_id:
        # Machine-readable last line: `read -r ... <<< "$(… | tail -n 1)"`.
        print(f"subagent_session_id={session_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
