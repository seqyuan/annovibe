import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * 会话切换期间的「迟到响应」守卫。
 *
 * 这是一组**源码守卫**，不是行为测试：`hooks/useAgentSession.ts` 是 React hook，
 * 本仓没有 DOM 测试环境，而这类缺陷的形态就是「删掉一行守卫，所有单测仍然绿」。
 * 同一个类出过两次：`SkillsConfig` 的迟到 `saveError`（tech-debt §35）与这里的
 * `get_tools` / `get_commands`。所以钉住那一行本身，并说明它为什么必须在那个位置。
 *
 * 为什么后果不只是显示错：
 * - `toolPreset` / `memoryTools` → `getPromptToolNames()` → 下一次 prompt 的 `toolNames`
 *   （以及创建会话时的 `toolNames[]`）。会话 A 的 preset 落到会话 B 上，就是**权限集合**
 *   错位，不是下拉框错位。
 * - `slashCommands` 落错会话只是菜单错，但同样不该由一个已经不在屏幕上的会话来决定。
 * - 复检点必须在 `await` **之后**：await 之前的判断证明不了响应回来时用户还在看哪个会话。
 */

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "hooks", "useAgentSession.ts"), "utf8");

/** 截取一个 `const name = useCallback(...` 到它下一个兄弟声明之间的文本。 */
function sliceCallback(name) {
  const start = source.indexOf(`const ${name} = useCallback(`);
  assert.ok(start >= 0, `找不到 ${name}`);
  const next = source.indexOf("\n  const ", start + 10);
  return source.slice(start, next === -1 ? undefined : next);
}

test("loadTools 在 await 之后校验会话归属，再写 toolPreset", () => {
  const body = sliceCallback("loadTools");
  const guard = body.indexOf("sessionIdRef.current !== sid");
  const write = body.indexOf("setToolPresetState(");
  assert.ok(guard >= 0, "loadTools 没有会话归属复检：慢响应会把 A 的工具集装到 B 上");
  assert.ok(write > guard, "复检必须在 setToolPresetState 之前");
  assert.match(body, /if \(!tools \|\| sessionIdRef\.current !== sid\) return;/);
});

test("loadSlashCommands 在 await 之后校验会话归属（成功与失败两条路）", () => {
  const body = sliceCallback("loadSlashCommands");
  const guards = body.split("sessionIdRef.current !== sid").length - 1;
  assert.equal(guards, 2, `成功与 catch 各需一次复检，实际 ${guards}`);
  const firstWrite = body.indexOf("setSlashCommands(");
  assert.ok(body.indexOf("sessionIdRef.current !== sid") < firstWrite, "复检必须在写 state 之前");
});

test("挂载流程在 loadTools 之后、connectEvents 之前再复检一次", () => {
  const load = source.indexOf("await loadTools(session.id);");
  assert.ok(load >= 0, "找不到挂载流程里的 loadTools 调用");
  const connect = source.indexOf("connectEvents(session.id, { replay: true });", load);
  assert.ok(connect > load, "找不到该调用之后的 connectEvents");
  const between = source.slice(load, connect);
  assert.ok(
    between.includes("sessionIdRef.current !== session.id"),
    "loadTools 之后缺归属复检：切到 B 之后会把 A 的 SSE 接回来（清理刚断开）",
  );
});
