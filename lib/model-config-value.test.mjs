import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { clearResolvedConfigValueCache, resolveConfigValue } = await import("./model-config-value.ts");

// 每个用例都从干净的缓存开始：`!cmd` 结果按命令字符串缓存 60s，跨用例复用会互相污染。
test.beforeEach(() => clearResolvedConfigValueCache());

// ── 字面量 ──────────────────────────────────────────────────────────────

test("literal values are trimmed and returned as-is", () => {
  assert.equal(resolveConfigValue("sk-live-1234"), "sk-live-1234");
  assert.equal(resolveConfigValue("  sk-padded \n"), "sk-padded");
  // 中间空白属于值本身
  assert.equal(resolveConfigValue("Bearer sk-x"), "Bearer sk-x");
});

test("blank and non-string inputs resolve to undefined", () => {
  assert.equal(resolveConfigValue(""), undefined);
  assert.equal(resolveConfigValue("   \n\t "), undefined);
  for (const junk of [undefined, null, 42, {}, []]) {
    assert.equal(resolveConfigValue(junk), undefined, String(junk));
  }
});

test("unresolvable $-references fall back to literals", () => {
  // 不是合法变量名 / 不是整串引用 → 当字面量（宁可发出去让人看到，也不静默删掉配置）
  for (const raw of ["$", "$$", "$1abc", "${}", "$FOO-bar", "${FOO", "a$FOO", "$FOO BAR"]) {
    assert.equal(resolveConfigValue(raw, { env: { FOO: "leak" } }), raw, raw);
  }
});

// ── $ENV_VAR / ${ENV_VAR} ───────────────────────────────────────────────

test("$NAME and ${NAME} read the environment", () => {
  const env = { PI_TOKEN: "  tok-from-env  ", OTHER: "other" };
  assert.equal(resolveConfigValue("$PI_TOKEN", { env }), "tok-from-env");
  assert.equal(resolveConfigValue("${PI_TOKEN}", { env }), "tok-from-env");
  // 首尾空白不影响引用识别（粘贴进输入框的常见形态）
  assert.equal(resolveConfigValue("  ${PI_TOKEN}  ", { env }), "tok-from-env");
});

test("unset or blank env vars resolve to undefined", () => {
  const env = { EMPTY: "", BLANK: "   " };
  assert.equal(resolveConfigValue("$MISSING", { env }), undefined);
  assert.equal(resolveConfigValue("${MISSING}", { env }), undefined);
  assert.equal(resolveConfigValue("$EMPTY", { env }), undefined);
  assert.equal(resolveConfigValue("${BLANK}", { env }), undefined);
});

// ── !shell-command ──────────────────────────────────────────────────────

test("!command returns the trimmed stdout", () => {
  assert.equal(resolveConfigValue("!printf abc"), "abc");
  assert.equal(resolveConfigValue("! printf '  padded  \\n' "), "padded");
});

test("!command failures resolve to undefined (no throw, no leak)", () => {
  assert.equal(resolveConfigValue("!exit 3"), undefined);
  assert.equal(resolveConfigValue("!printf ''"), undefined);
  assert.equal(resolveConfigValue("!command-that-does-not-exist-xyz"), undefined);
});

test("!command output over 64 KiB is treated as a failure", () => {
  // 读错文件（`!cat ~/.zsh_history`）不该把几 MB 塞进请求头。
  assert.equal(resolveConfigValue("!head -c 70000 /dev/zero | tr '\\0' 'a'"), undefined);
  // 边界内的输出照常可用
  assert.equal(resolveConfigValue("!head -c 100 /dev/zero | tr '\\0' 'a'")?.length, 100);
});

test("a bare ! resolves to undefined instead of running an empty command", () => {
  assert.equal(resolveConfigValue("!"), undefined);
  assert.equal(resolveConfigValue("!   "), undefined);
});

test("!command results are cached per command until cleared", () => {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-model-config-value-"));
  const counter = join(dir, "counter");
  // 每执行一次把计数写回文件并打印；缓存命中时不会再执行第二次。
  const command = `!n=$(cat ${counter} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${counter}; printf $n`;
  try {
    assert.equal(resolveConfigValue(command), "1");
    assert.equal(resolveConfigValue(command), "1");
    assert.equal(readFileSync(counter, "utf8").trim(), "1");
    clearResolvedConfigValueCache();
    assert.equal(resolveConfigValue(command), "2");
    // 不同命令各自缓存，不会互相顶掉
    assert.equal(resolveConfigValue("!printf other"), "other");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failed commands are cached too (one bad command does not respawn per header)", () => {
  const dir = mkdtempSync(join(tmpdir(), "annovibe-model-config-value-fail-"));
  const counter = join(dir, "counter");
  const command = `!n=$(cat ${counter} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${counter}; exit 1`;
  try {
    assert.equal(resolveConfigValue(command), undefined);
    assert.equal(resolveConfigValue(command), undefined);
    assert.equal(readFileSync(counter, "utf8").trim(), "1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
