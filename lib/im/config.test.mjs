import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/**
 * IM 配置的写盘必须是原子的。
 *
 * 为什么值得一条测试：`im.json` / `im-session.json` 是「读全文 → 改一处 → 整份覆盖」，
 * 旧的 `writeFileSync` 先截断再写，进程死在中途就留下半份 JSON，而 `readJsonFile()`
 * 把解析失败当成「没有配置」—— 项目 IM 绑定与配对状态就这样静默消失。
 * 原子写的另一个可观察特征（也正是它存在的原因）是权限位不再由 umask 决定。
 *
 * 隔离：`lib/im/paths.ts` 在调用时读 `getAgentDir()`，但仍先设好环境再 import。
 */

const agentDir = mkdtempSync(join(tmpdir(), "annovibe-imcfg-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const config = await import("./config.ts");
const { getImSecretsPath, getImSessionPath, getProjectImConfigPath } = await import("./paths.ts");

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-imcfg-ws-"));
  return dir;
}

function tempFilesIn(dir) {
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.includes(".tmp")) : [];
}

test("写 im.json 落的是原子写：0600、无残留临时文件、内容可解析", () => {
  const cwd = workspace();
  try {
    const written = config.writeProjectImConfig(cwd, { enabled: true, botId: "bot-1", requireMentionInGroup: false });
    const path = getProjectImConfigPath(cwd);

    assert.equal(written.botId, "bot-1");
    const raw = readFileSync(path, "utf8");
    assert.doesNotThrow(() => JSON.parse(raw), "im.json 必须是完整 JSON");
    assert.equal(JSON.parse(raw).botId, "bot-1");
    // 0600：`writeFileSync` 的 mode 会被 umask 吃掉，原子写是 chmod 后再 rename。
    assert.equal(statSync(path).mode & 0o777, 0o600, `im.json 权限是 ${(statSync(path).mode & 0o777).toString(8)}`);
    assert.deepEqual(tempFilesIn(join(cwd, ".annovibe")), [], "原子写不该留下 .tmp");

    // 覆盖写走同一条路（读旧值 → merge → 整份覆盖）。
    config.writeProjectImConfig(cwd, { allowedUsers: ["u1"] });
    const again = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(again.botId, "bot-1");
    assert.deepEqual(again.allowedUsers, ["u1"]);
    assert.deepEqual(tempFilesIn(join(cwd, ".annovibe")), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("im-session.json 同样走原子写，clear 之后才消失", () => {
  const cwd = workspace();
  try {
    config.writeProjectImSession(cwd, "session-123");
    const path = getImSessionPath(cwd);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).sessionId, "session-123");
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(tempFilesIn(join(agentDir, "im-sessions")), []);

    assert.equal(config.clearProjectImSession(cwd), true);
    assert.equal(existsSync(path), false);
    assert.equal(config.clearProjectImSession(cwd), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("清空 secrets 写的是 {}，且不截断成空文件", () => {
  const cwd = workspace();
  try {
    config.writeProjectImSecrets(cwd, "  secret-value  ");
    const path = getImSecretsPath(cwd);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).botSecret, "secret-value");

    config.clearProjectImSecrets(cwd);
    assert.equal(readFileSync(path, "utf8").trim(), "{}", "清空必须是合法的 {}，不是空文件");
    assert.deepEqual(tempFilesIn(join(agentDir, "im-secrets")), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("坏文件不会被读成配置（前提：readJsonFile 对半份 JSON 返回 null）", () => {
  const cwd = workspace();
  try {
    mkdirSync(join(cwd, ".annovibe"), { recursive: true });
    writeFileSync(getProjectImConfigPath(cwd), '{"enabled": true, "bot');
    assert.equal(config.readProjectImConfig(cwd), null);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
