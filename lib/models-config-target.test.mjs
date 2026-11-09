import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isDanglingLink, resolveModelsJsonTarget } = await import("./models-config-target.ts");
const { writeModelsJson } = await import("./models-config-write.ts");

/** 一次性沙箱：每个用例一个目录，结束即删（不碰真实的 `~/.pi`）。 */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-models-target-"));
  return { dir, path: (name) => join(dir, name), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a missing file writes to its own path (creation is not a link case)", () => {
  const box = sandbox();
  try {
    const path = box.path("models.json");
    assert.deepEqual(resolveModelsJsonTarget(path), { ok: true, path });
    assert.equal(isDanglingLink(path), false);
  } finally {
    box.cleanup();
  }
});

test("a regular file writes to its own path", () => {
  const box = sandbox();
  try {
    const path = box.path("models.json");
    writeFileSync(path, "{}", "utf8");
    assert.deepEqual(resolveModelsJsonTarget(path), { ok: true, path });
  } finally {
    box.cleanup();
  }
});

test("a symlink resolves to its target, so the link itself survives the write", () => {
  const box = sandbox();
  try {
    const target = box.path("dotfiles-models.json");
    const link = box.path("models.json");
    writeFileSync(target, '{"providers":{}}', "utf8");
    symlinkSync(target, link);

    assert.deepEqual(resolveModelsJsonTarget(link), { ok: true, path: target });
    // **真的写一次**：这条断言的意义全在「写盘用的是解析后的路径」。只调
    // `resolveModelsJsonTarget()` 是不够的 —— 那样 `writeModelsJson()` 即使忘了用
    // `target.path`（rename 落在链接上、把链接换成普通文件），这个用例仍然绿。
    const written = writeModelsJson(link, { providers: { alpha: { models: [{ id: "m" }] } } });
    assert.deepEqual(written, { ok: true });
    // 链接还是链接，目标内容真的更新了（「保存不再替换链接」的契约）
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(JSON.parse(readFileSync(target, "utf8")).providers.alpha.models[0].id, "m");
  } finally {
    box.cleanup();
  }
});

test("a relative symlink resolves through the link's directory", () => {
  const box = sandbox();
  try {
    const link = box.path("models.json");
    writeFileSync(box.path("real.json"), "{}", "utf8");
    symlinkSync("./real.json", link); // 相对目标：必须按链接所在目录解析，不是 cwd
    const resolved = resolveModelsJsonTarget(link);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.path, box.path("real.json"));
    assert.equal(readFileSync(resolved.path, "utf8"), "{}");
  } finally {
    box.cleanup();
  }
});

test("a dangling symlink is refused instead of being replaced by a plain file", () => {
  const box = sandbox();
  try {
    const link = box.path("models.json");
    symlinkSync(box.path("gone.json"), link);
    assert.equal(isDanglingLink(link), true);
    assert.deepEqual(resolveModelsJsonTarget(link), { ok: false, reason: "dangling-link" });
    // 没有目标可写，链接也不该被当成普通文件
    assert.equal(statSync(link, { throwIfNoEntry: false }), undefined);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
  } finally {
    box.cleanup();
  }
});
