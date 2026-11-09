import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * **接线**护栏（不是风格检查）：审计 R8-F2 在变异副本里证明了这条链上一个断言都没有。
 *
 * 7 个变异全绿：把 `get_state.subagentCeiling` 改成 `undefined`、把 `setImmediate` 换回
 * 同步写盘、把 `before_agent_start` 换成不存在的钩子事件名、删掉 `session_shutdown`
 * 的 dispose、把"只有 `subagent` 才写审计"的条件去掉、去掉 `sync()` 里对 dispose 的
 * 守卫 —— 纯函数测试一条都抓不到，因为它们测的模块里根本没有这些调用点。
 *
 * 写法照 `lib/subagent-streaming-guards.test.mjs`（那里已经把这条路走通了）：
 *
 *  - 先 `stripComments()`：注释里出现的名字**不算**（`// appendSubagentAudit(...)`）；
 *  - 只匹配**调用语法**：参数名、局部变量名、方法签名都不参与；
 *  - `rpc-manager.ts` 无法在 `node --test` 下加载（SDK / React），所以这类断言只能看源码
 *    文本 —— 这与 `lib/agent-command-gate.test.mjs` 的做法一致。
 *
 * 每条断言的"改坏一次必须变红"在 `docs/` 的审计报告里有对照表。
 */

const here = dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------------- *
 * 源码工具（与 subagent-streaming-guards.test.mjs 同形；注释里的名字不算）
 * ------------------------------------------------------------------------- */

function stripComments(source) {
  let out = "";
  let index = 0;
  let previousSignificant = "";
  const regexAllowedAfter = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (char === "/" && next === "/") {
      const newline = source.indexOf("\n", index);
      index = newline === -1 ? source.length : newline;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
      out += " ";
      continue;
    }
    if (char === "'" || char === "\"" || char === "`") {
      const quote = char;
      out += char;
      index += 1;
      while (index < source.length) {
        const inner = source[index];
        if (inner === "\\") {
          out += inner + (source[index + 1] ?? "");
          index += 2;
          continue;
        }
        out += inner;
        index += 1;
        if (inner === quote) break;
      }
      previousSignificant = quote;
      continue;
    }
    if (char === "/" && regexAllowedAfter.has(previousSignificant)) {
      out += char;
      index += 1;
      let inClass = false;
      while (index < source.length) {
        const inner = source[index];
        if (inner === "\\") {
          out += inner + (source[index + 1] ?? "");
          index += 2;
          continue;
        }
        out += inner;
        index += 1;
        if (inner === "[") inClass = true;
        else if (inner === "]") inClass = false;
        else if (inner === "/" && !inClass) break;
        else if (inner === "\n") break;
      }
      previousSignificant = "/";
      continue;
    }
    out += char;
    if (!/\s/.test(char)) previousSignificant = char;
    index += 1;
  }
  return out;
}

/** 从 `{` 开始按大括号配对，返回块体（含两侧大括号）。 */
function matchBrace(code, bodyStart) {
  let depth = 0;
  for (let index = bodyStart; index < code.length; index += 1) {
    const char = code[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(bodyStart, index + 1);
    }
  }
  return null;
}

/** 从 `[` 开始按方括号配对，返回数组字面量（含两侧方括号）。 */
function matchBracket(code, bodyStart) {
  let depth = 0;
  for (let index = bodyStart; index < code.length; index += 1) {
    const char = code[index];
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) return code.slice(bodyStart, index + 1);
    }
  }
  return null;
}

/** 找出所有叫 `name` 的函数/方法的函数体（签名与参数名不参与匹配）。 */
function extractFunctionBodies(code, name) {
  const bodies = [];
  const pattern = new RegExp(`(?<![.\\w$])${name}\\s*[=(]`, "g");
  for (const match of code.matchAll(pattern)) {
    let depth = 0;
    let index = match.index + match[0].length;
    if (code[index - 1] === "(") depth = 1;
    for (; index < code.length; index += 1) {
      const char = code[index];
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      else if (char === ";" && depth === 0) break;
      else if (char === "{") {
        const arrowBody = />\s*$/.test(code.slice(Math.max(0, index - 8), index));
        if (depth !== 0 && !arrowBody) continue;
        const body = matchBrace(code, index);
        if (body) bodies.push(body);
        break;
      }
    }
  }
  return bodies;
}

/** `switch (type)` 里的一条 `case` 块：从 `case "x"` 到下一个 `case "y"` 之前。 */
function caseBlock(code, from, to) {
  const start = code.indexOf(`case "${from}"`);
  const end = code.indexOf(`case "${to}"`);
  assert.ok(start >= 0, `找不到 case "${from}"`);
  assert.ok(end > start, `找不到 case "${to}"（在 "${from}" 之后）`);
  return code.slice(start, end);
}

const rpcSource = stripComments(readFileSync(join(here, "rpc-manager.ts"), "utf8"));
const ceilingExtensionSource = stripComments(
  readFileSync(join(here, "subagent-ceiling-extension.ts"), "utf8"),
);

/* ------------------------------------------------------------------------- *
 * ① get_state 的两个字段
 * ------------------------------------------------------------------------- */

test("get_state 仍然返回 subagentCeiling 与 subagentControl 两个快照", () => {
  const block = caseBlock(rpcSource, "get_state", "set_model");
  // 值必须是"算出来的快照"，不是 `undefined` / `null` 占位：把字段挂成 `undefined`
  // 在 0.8.196 的变异里是全绿的（R8-F2 M5）。
  assert.match(
    block,
    /subagentCeiling:\s*subagentCeilingSnapshot\s*\(/,
    "get_state 丢了 subagentCeiling 快照（→ undefined 时客户端分不清'没接线'与'字段缺失'）",
  );
  assert.match(
    block,
    /subagentControl:\s*this\.subagentControlCapabilities\s*\(/,
    "get_state 丢了 subagentControl 快照",
  );
});

test("get_state 的 ceiling 快照取的是**盒子**（未接线是 null，不是缺字段）", () => {
  const block = caseBlock(rpcSource, "get_state", "set_model");
  assert.match(block, /subagentCeilingSnapshot\s*\(\s*this\.subagentCeiling\s*\)/);
});

/* ------------------------------------------------------------------------- *
 * ①b 能力上限的三条接线：模式来源 / 快照搭在能力应答上 / 面板读它
 * ------------------------------------------------------------------------- */

// 这一组是 §23 第 1 条后半与第 3 条的**接线**守卫：纯函数测试能证明
// `resolveSubagentCeilingMode()` 与 `describeCeilingHint()` 自己对，但证明不了
// 盒子真的调了前者、`subagent_capabilities` 真的带上了后者。三条都能被一次
// 无心的"简化"删掉，而删掉之后的症状恰好是**静默**的（设置项不生效 / 面板不说
// 话），与 R8-F2 那批变异同一类。

test("ceiling 盒子按 env > settings > dry-run 解析模式（设置项不是装饰）", () => {
  const bodies = extractFunctionBodies(ceilingExtensionSource, "createSubagentCeilingBox");
  assert.equal(bodies.length, 1, "createSubagentCeilingBox 必须存在且只有一个定义");
  const body = bodies[0];
  assert.match(
    body,
    /resolveSubagentCeilingMode\s*\(/,
    "盒子不再调用 resolveSubagentCeilingMode：ANNOVIBE_SUBAGENT_CEILING 或 annovibe-settings.json 会静默失效",
  );
  assert.match(body, /process\.env\[SUBAGENT_CEILING_MODE_ENV\]/, "环境变量是解析链的第一段");
  assert.match(
    body,
    /readAnnoVibeSettings\(\)\.subagentCeiling/,
    "设置文件是解析链的第二段（§23 第 3 条：默认值落 settings）",
  );
  // `deps.mode` 仍然是测试/探针的注入点，且必须能在读设置之前短路（否则单测会
  // 依赖开发机上的真实设置文件）。
  assert.match(body, /options\.deps\?\.mode === undefined/, "deps.mode 必须仍然优先且短路设置读取");
});

test("subagent_capabilities 的应答里带上 ceiling 快照（零额外请求）", () => {
  const manager = rpcSource;
  const attach = extractFunctionBodies(manager, "attachSubagentControl")[0];
  assert.ok(attach, "attachSubagentControl 必须存在");
  assert.match(
    attach,
    /ceiling:\s*\(\)\s*=>\s*subagentCeilingSnapshot\s*\(\s*this\.subagentCeiling\s*\)/,
    "控制面盒子没拿到 ceiling 读取器：面板就永远看不到“上限没生效”",
  );
});

test("SubagentPanel 渲染 describeCeilingHint() 的那一行（抽屉关着不挂它）", () => {
  const panel = stripComments(
    readFileSync(join(here, "..", "components", "SubagentPanel.tsx"), "utf8"),
  );
  assert.match(panel, /describeCeilingHint\(control\?\.capabilities\.ceiling\)/);
  assert.match(panel, /data-testid="subagent-ceiling-hint"/);
  // 抽屉（`SubagentFloatingPanel`）只在 `open` 为真时挂载 `SubagentPanel`，所以
  // 「关着不发请求 / 不渲染」由那一层保证；这里只钉住提示行没有自己发请求。
  assert.doesNotMatch(panel, /subagent_capabilities/, "面板不自己发请求：能力来自 control binding");
});

/* ------------------------------------------------------------------------- *
 * ② 审计行：热路径上没有同步磁盘写
 * ------------------------------------------------------------------------- */

test("scheduleSubagentAudit() 在 setImmediate 回调里写盘，热路径上没有同步写", () => {
  const bodies = extractFunctionBodies(rpcSource, "scheduleSubagentAudit");
  assert.equal(bodies.length, 1, "scheduleSubagentAudit 必须存在且只有一个定义");
  const body = bodies[0];

  const immediate = body.indexOf("setImmediate(");
  assert.ok(immediate >= 0, "setImmediate 被删了：一次 tool_execution_start 会同步 stat+append");
  const arrow = body.indexOf("=>", immediate);
  assert.ok(arrow > immediate, "setImmediate 的回调形状变了，更新本守卫");
  const callback = matchBrace(body, body.indexOf("{", arrow));
  assert.ok(callback, "拿不到 setImmediate 的回调体");
  assert.match(
    callback,
    /(?<![\w$])appendSubagentAudit\s*\(/,
    "appendSubagentAudit 不在 setImmediate 回调里：热路径重新开始同步写盘",
  );

  // 回调之外也不许出现（否则两条路都在写）。
  const outside = body.slice(0, body.indexOf("{", arrow)) + body.slice(body.indexOf("{", arrow) + callback.length);
  assert.doesNotMatch(
    outside,
    /(?<![\w$])appendSubagentAudit\s*\(/,
    "appendSubagentAudit 在回调之外被调用（热路径 / 重复写）",
  );
});

test("只有 name === 'subagent' 的工具调用才排审计行", () => {
  const block = caseBlock(rpcSource, "tool_execution_start", "tool_execution_end");
  assert.match(
    block,
    /if\s*\(\s*name\s*===\s*"subagent"\s*\)\s*(?:this\.)?scheduleSubagentAudit\s*\(/,
    "条件没了：每个工具调用都会写一行审计（R8-F2 M8）",
  );
});

/* ------------------------------------------------------------------------- *
 * ③ set_tools 之后同步 ceiling（且不吞掉 rejection）—— 覆盖 C3
 * ------------------------------------------------------------------------- */

test("set_tools 之后同步一次 ceiling，并且 .catch() 掉 rejection", () => {
  const block = caseBlock(rpcSource, "set_tools", "abort_compaction");
  assert.match(
    block,
    /(?<![\w$])subagentCeiling\?\.sync\s*\(/,
    "set_tools 之后的 sync 被删了：父关掉的工具要等到下一轮 before_agent_start 才传下去",
  );
  assert.match(
    block,
    /sync\s*\(\s*\)\s*\.catch\s*\(/,
    "`void …sync()` 没有 .catch()：一次 reject 就是未处理的 rejection（Node ≥15 → uncaughtException）",
  );
});

/* ------------------------------------------------------------------------- *
 * ④ 扩展注册的四个工厂 + ceiling 的两个事件
 * ------------------------------------------------------------------------- */

test("extensionFactories 里四个 inline 工厂都在（删一个就是一条静默失效）", () => {
  const start = rpcSource.indexOf("extensionFactories:");
  assert.ok(start >= 0, "extensionFactories 不见了");
  const block = matchBracket(rpcSource, rpcSource.indexOf("[", start));
  assert.ok(block, "拿不到 extensionFactories 数组");
  for (const factory of [
    "registerAnnoVibePlotKernelExtension",
    "registerAnnoVibeMemoryExtension",
    "registerAnnovibeSystemPromptExtension",
    "registerSubagentCeilingExtension",
  ]) {
    assert.match(
      block,
      // 前两个是裸引用、后两个是调用 —— 只锚名字（"被传进数组"就是全部要求）。
      new RegExp(`(?<![\\w$])${factory}\\b`),
      `extensionFactories 里没有 ${factory}：0.8.173 那种"注册了但没生效"会重演`,
    );
  }
});

test("ceiling 扩展订阅的是 session_start / before_agent_start / session_shutdown", () => {
  for (const event of ["session_start", "before_agent_start", "session_shutdown"]) {
    assert.match(
      ceilingExtensionSource,
      new RegExp(`pi\\.on\\(\\s*"${event}"`),
      `没订阅 ${event}：${event === "before_agent_start" ? "父关掉的工具从第二轮起传不下去（R8-F2 M12）" : "生命周期断了一半"}`,
    );
  }
});

test("session_start 的 handler 真的重新接上（reload 之后重新注册的唯一入口）", () => {
  const start = ceilingExtensionSource.indexOf('pi.on("session_start"');
  assert.ok(start >= 0, "session_start 的注册点不见了");
  const arrow = ceilingExtensionSource.indexOf("=>", start);
  const handler = matchBrace(ceilingExtensionSource, ceilingExtensionSource.indexOf("{", arrow));
  assert.ok(handler, "拿不到 session_start 的 handler 体");
  assert.match(handler, /(?<![\w$])attachSessionId\s*\(/, "session_start 不再缓存 session id");
  assert.match(handler, /(?<![\w$])sync\s*\(/, "session_start 不再 sync：reload 之后 ceiling 永不重新注册（R8-F1）");
});

/* ------------------------------------------------------------------------- *
 * ⑤ destroy() 的 dispose 顺序
 * ------------------------------------------------------------------------- */

test("destroy() 先释放控制面、再释放 ceiling", () => {
  const bodies = extractFunctionBodies(rpcSource, "destroy");
  assert.equal(bodies.length, 1, "destroy() 必须存在且只有一个定义");
  const body = bodies[0];
  const control = body.indexOf("subagentControl?.dispose(");
  const ceiling = body.indexOf("subagentCeiling?.dispose(");
  assert.ok(control >= 0, "destroy() 不再释放控制面");
  assert.ok(ceiling >= 0, "destroy() 不再释放 ceiling（注册会活过它的 wrapper）");
  assert.ok(
    control < ceiling,
    "顺序反了：在途的 steer/stop 必须先在控制面失败，而不是先失去 ceiling 语义",
  );
});

/* ------------------------------------------------------------------------- *
 * ⑤ 项目信任 → `denyExtensions` 的接线（§23 第 2 条）
 * ------------------------------------------------------------------------- *
 *
 * 盒子是纯的：信任是**注入的**（`resolveProjectTrusted`），它自己不 import SDK。
 * 于是"盒子把 fail-closed 做对了"与"生产路径真的喂了信任"是两件事，后者只有源码
 * 能看见 —— 一个不传 reader 的盒子会**静默**把每个项目都当未信任（dry-run 下看不
 * 出来，enforce 下子 agent 突然没有扩展，而且没人说是为什么）。
 */

test("rpc-manager 给 ceiling 盒子喂了项目信任读取器（走 project-trust.ts 的既有 API）", () => {
  assert.match(
    rpcSource,
    /getProjectTrustStatus\s*\(/,
    "rpc-manager 不再读项目信任：denyExtensions 永远停在 fail-closed 的 true",
  );
  // 只截 `createSubagentCeilingBox({ … })` 那一段：`extractFunctionBodies` 在
  // `): Promise<{ … }> {` 这种返回类型上会停在类型字面量上（它按括号配对），
  // 拿不到函数体，所以这里按调用点定位。
  const at = rpcSource.indexOf("createSubagentCeilingBox({");
  assert.ok(at >= 0, "startRpcSession 不再创建 ceiling 盒子");
  const end = rpcSource.indexOf("});", at);
  assert.ok(end > at, "拿不到 createSubagentCeilingBox 的参数体");
  const call = rpcSource.slice(at, end);
  assert.match(
    call,
    /resolveProjectTrusted:\s*\(\)\s*=>\s*getProjectTrustStatus\s*\(\s*cwd/,
    "盒子的信任读取器必须读这个会话的 cwd（不是 process.cwd()）",
  );
});

test("盒子从不自己 import project-trust（信任是入参，不是环境）", () => {
  // 一条 `import ... from "./project-trust"` 会把 SDK 拖进 `npm test` 的加载路径，
  // 并让盒子的单测依赖开发机上真实存在的 trust 文件。
  assert.doesNotMatch(ceilingExtensionSource, /from\s+"\.\/project-trust/);
  const bodies = extractFunctionBodies(ceilingExtensionSource, "createSubagentCeilingBox");
  assert.equal(bodies.length, 1);
  assert.match(bodies[0], /projectTrustForCeiling\s*\(/, "盒子不再调用 projectTrustForCeiling：fail-closed 掉了");
  assert.match(
    bodies[0],
    /resolveProjectTrusted/,
    "盒子没接 resolveProjectTrusted：每个项目都会被当成未信任",
  );
});
