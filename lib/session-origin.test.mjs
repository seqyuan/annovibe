import assert from "node:assert/strict";
import test from "node:test";

const { classifySessionOrigin } = await import("./session-origin.ts");
const { buildSessionTree } = await import("./session-sidebar-model.ts");

const ROOT = "/home/me/.pi/agent/sessions";
const CWD_DIR = "--Volumes-data-work--";

function classify(filePath, extra = {}) {
  return classifySessionOrigin({ filePath, sessionsRoot: ROOT, ...extra });
}

test("a top-level file with no parent header is a root session", () => {
  const result = classify(`${ROOT}/${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08.jsonl`);
  assert.deepEqual(result, { origin: "root", reason: "top-level-no-parent" });
});

test("a top-level file that names a parent is a fork", () => {
  const result = classify(`${ROOT}/${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08.jsonl`, {
    parentSession: `${ROOT}/${CWD_DIR}/2026-11-01T00-00-00-000Z_019f0000.jsonl`,
  });
  assert.deepEqual(result, { origin: "fork", reason: "top-level-with-parent" });
});

test("the run-<N>/session.jsonl layout is a subagent child", () => {
  // Real shape on this machine: the directory name is NOT the session id.
  const filePath = `${ROOT}/${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08/9d14247a/run-0/session.jsonl`;
  assert.deepEqual(classify(filePath), { origin: "subagent", reason: "subagent-run-dir" });
  // Same answer with a parent header: the header is only corroboration.
  assert.deepEqual(
    classify(filePath, { parentSession: `${ROOT}/${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08.jsonl` }),
    { origin: "subagent", reason: "subagent-run-dir" },
  );
  // And without one — measured to happen on the same machine.
  assert.deepEqual(classify(`${ROOT}/${CWD_DIR}/2026-07-24T00-01-42-398Z_019f916d/e9ebc226/run-1/session.jsonl`), {
    origin: "subagent",
    reason: "subagent-run-dir",
  });
});

test("the forks/<runDir>/<file>.jsonl layout is a subagent child", () => {
  const filePath = `${ROOT}/${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08/forks/9d14247a/2026-11-02T02-20-00-000Z_01a19c00.jsonl`;
  assert.deepEqual(classify(filePath), { origin: "subagent", reason: "subagent-forks-dir" });
  // A `forks` segment is only meaningful as a directory, never as the file name.
  assert.deepEqual(classify(`${ROOT}/${CWD_DIR}/forks.jsonl`), { origin: "root", reason: "top-level-no-parent" });
});

test("an unfamiliar depth is unknown, not guessed", () => {
  // Three segments, no `forks`, no run dir: some nested directory we cannot name.
  assert.deepEqual(classify(`${ROOT}/${CWD_DIR}/nested/2026-11-02T02-13-59-074Z_01a19a08.jsonl`), {
    origin: "unknown",
    reason: "unexpected-depth",
  });
  // A file directly inside the sessions root is not a session layout either.
  assert.deepEqual(classify(`${ROOT}/2026-11-02T02-13-59-074Z_01a19a08.jsonl`), {
    origin: "unknown",
    reason: "unexpected-depth",
  });
});

test("a relative path is unknown without a root to compare against", () => {
  assert.deepEqual(classify(`${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08.jsonl`), {
    origin: "unknown",
    reason: "not-absolute",
  });
  assert.deepEqual(classify("sessions/x/y.jsonl"), { origin: "unknown", reason: "not-absolute" });
});

test("a `..` escape resolves outside the sessions root", () => {
  assert.deepEqual(classify(`${ROOT}/../../etc/2026-11-02T02-13-59-074Z_01a19a08.jsonl`), {
    origin: "unknown",
    reason: "outside-sessions-root",
  });
  // Lexically inside, but escapes and comes back — still not our file.
  assert.deepEqual(classify(`${ROOT}/../sessions-evil/${CWD_DIR}/a.jsonl`), {
    origin: "unknown",
    reason: "outside-sessions-root",
  });
  assert.deepEqual(classify("/home/me/.pi/agent/sessions-evil/a.jsonl"), {
    origin: "unknown",
    reason: "outside-sessions-root",
  });
});

test("windows separators and drive letters classify by segment", () => {
  const winRoot = "C:\\Users\\me\\.pi\\agent\\sessions";
  const top = "C:\\Users\\me\\.pi\\agent\\sessions\\--C--work--\\2026-11-02T02-13-59-074Z_01a19a08.jsonl";
  assert.deepEqual(classifySessionOrigin({ filePath: top, sessionsRoot: winRoot }), {
    origin: "root",
    reason: "top-level-no-parent",
  });
  assert.deepEqual(classifySessionOrigin({ filePath: top, sessionsRoot: winRoot, parentSession: "C:\\p.jsonl" }), {
    origin: "fork",
    reason: "top-level-with-parent",
  });
  const child = "C:\\Users\\me\\.pi\\agent\\sessions\\--C--work--\\parent\\grp\\run-3\\session.jsonl";
  assert.deepEqual(classifySessionOrigin({ filePath: child, sessionsRoot: winRoot }), {
    origin: "subagent",
    reason: "subagent-run-dir",
  });
  assert.deepEqual(classifySessionOrigin({ filePath: "C:\\x\\a.jsonl", sessionsRoot: winRoot }), {
    origin: "unknown",
    reason: "outside-sessions-root",
  });
});

test("a trailing separator on sessionsRoot changes nothing", () => {
  const cases = [
    { filePath: `${ROOT}/${CWD_DIR}/a.jsonl`, extra: {} },
    { filePath: `${ROOT}/${CWD_DIR}/a.jsonl`, extra: { parentSession: "/x/y.jsonl" } },
    { filePath: `${ROOT}/${CWD_DIR}/p/grp/run-2/session.jsonl`, extra: {} },
    { filePath: `${ROOT}/${CWD_DIR}/p/forks/r/a.jsonl`, extra: {} },
  ];
  for (const { filePath, extra } of cases) {
    assert.deepEqual(
      classifySessionOrigin({ filePath, sessionsRoot: `${ROOT}/`, ...extra }),
      classifySessionOrigin({ filePath, sessionsRoot: ROOT, ...extra }),
    );
  }
  assert.deepEqual(classifySessionOrigin({ filePath: `${ROOT}/${CWD_DIR}/a.jsonl`, sessionsRoot: `${ROOT}/` }), {
    origin: "root",
    reason: "top-level-no-parent",
  });
});

test("two segments without a .jsonl extension is an unexpected filename", () => {
  assert.deepEqual(classify(`${ROOT}/${CWD_DIR}/notes.txt`), {
    origin: "unknown",
    reason: "unexpected-filename",
  });
  assert.deepEqual(classify(`${ROOT}/${CWD_DIR}/2026-11-02T02-13-59-074Z_01a19a08.jsonl.bak`), {
    origin: "unknown",
    reason: "unexpected-filename",
  });
});

test("buildSessionTree does not attach a subagent child to its parent", () => {
  const session = (id, origin, parentSessionId) => ({
    path: `/home/me/.pi/agent/sessions/--c--/${id}.jsonl`,
    id,
    cwd: "/work",
    created: "2026-11-02T00:00:00.000Z",
    modified: "2026-11-02T00:00:00.000Z",
    messageCount: 1,
    firstMessage: id,
    origin,
    ...(parentSessionId ? { parentSessionId } : {}),
  });

  const tree = buildSessionTree([
    session("parent", "root", undefined),
    session("fork", "fork", "parent"),
    // Carries a parent link, but it is a subagent child session — no edge.
    session("child", "subagent", "parent"),
    // Same rule for a file we could not classify.
    session("mystery", "unknown", "parent"),
  ]);

  const roots = tree.map((node) => node.session.id).sort();
  assert.deepEqual(roots, ["child", "mystery", "parent"]);
  const parent = tree.find((node) => node.session.id === "parent");
  assert.deepEqual(parent.children.map((node) => node.session.id), ["fork"]);
});

test("buildSessionTree keeps a fork with an unresolvable parent at the root", () => {
  const tree = buildSessionTree([
    {
      path: "/home/me/.pi/agent/sessions/--c--/a.jsonl",
      id: "a",
      cwd: "/work",
      created: "2026-11-02T00:00:00.000Z",
      modified: "2026-11-02T00:00:00.000Z",
      messageCount: 1,
      firstMessage: "a",
      origin: "fork",
      parentSessionId: undefined,
    },
  ]);
  assert.deepEqual(tree.map((node) => node.session.id), ["a"]);
});
