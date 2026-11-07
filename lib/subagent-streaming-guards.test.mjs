import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { INITIAL_AGENT_EVENT_STATE, reduceAgentEvent } = await import("./agent-event-model.ts");
const { isSubagentControlEvent } = await import("./subagent-control.ts");

/**
 * **删除即回归**的两条护栏（不是风格检查）。
 *
 * 0.8.190 的控制面引入了一张"缺一条就是回归"的清单，但审计 R4 §3 的变异测试证明
 * 这两条**没有任何自动化覆盖**：
 *
 * - **M1**：把 `lib/rpc-manager.ts` 的 `this.emitTransient(...)` 换回 `this.emit(...)`
 *   → `npm test` 仍然全绿。
 *   后果：`jobs-changed`（子 agent 输出期 ~1 次/秒）挤进 200 条 replay 环，几秒后
 *   一次重连就丢掉全部 `message_update` delta → 客户端 `replay_gap` → 整段会话重载；
 *   同时 `recordRuntimeEvent()` 刷新 `lastEventAtMs`，25 s 的 stall 自愈被指示灯续命。
 * - **M2**：删掉 `hooks/useAgentSession.ts` 里 `!isSubagentControlEvent(event.type)`
 *   → 同样全绿（只有一个 eslint warning，`eslint .` 退出 0，CI 不拦）。
 *   后果：一条安静但真卡死的流永远等不到兜底重载。
 *
 * 0.8.191 的第一版守卫**既假红又假绿**（审计 R6-F5）：它把断言锚在
 * `private emitTransient(event: AgentEvent): void` 这个字面签名和 `wireEvent` 这个
 * 局部变量名上 —— 参数改名、抽方法、在方法体里**提到**这三个名字的注释、把 M2 的
 * 排除抽成局部布尔，四种合法重构全部变红；而把 `bufferReplayEvent` +
 * `recordRuntimeEvent` 挪到 `emitTransient()` 的**调用点**（语义上完全一样地污染），
 * 6/6 全绿。
 *
 * 所以这一版的规则是：**先去掉注释，再只按调用语法匹配**。
 *  - 注释里出现 `bufferReplayEvent()` 不算（它没有被调用）；
 *  - `this.bufferReplayEvent(` / `.bufferReplayEvent(` / 裸调用都算（抽成模块级
 *    helper 之后接收者从 `this` 变成参数，污染不会因此消失）；
 *  - 签名/参数名/局部变量名不参与匹配。
 *
 * 两份断言各钉一半：**行为**（reducer 不会被控制面事件推着走）+ **接线**（源码里
 * 那两处调用点还在）。接线只能用源码文本断言 —— `hooks/` 与 `rpc-manager.ts` 都
 * 无法在 `node --test` 下加载（React / SDK），这与 `lib/agent-command-gate.test.mjs`
 * 的做法一致。
 */

const here = dirname(fileURLToPath(import.meta.url));
const MODEL_CONTEXT = { sessionId: "sid-1", toolProgress: () => undefined };

/* ------------------------------------------------------------------------- *
 * 源码工具：去注释 → 按调用形态匹配
 * ------------------------------------------------------------------------- */

/**
 * 去掉 `//` 与 `/* *\/` 注释，**保留**字符串 / 模板 / 正则字面量里的同样字符。
 *
 * 这就是"注释里的名字不算"的全部实现：注释先消失，后面所有正则都只看可执行代码。
 */
function stripComments(source) {
  let out = "";
  let index = 0;
  /** 上一个有意义的字符（判断 `/` 是正则还是除号，以及 `//` 是否是注释）。 */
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
      // 正则字面量：跳到未转义、不在字符类里的收尾 `/`（再吃掉 flags）。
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
        else if (inner === "\n") break; // 不是正则，别把整份源码吃掉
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

/** 从 `{` 开始按大括号配对，返回方法体（含两侧大括号）。 */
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

/**
 * 找出**所有**叫 `name` 的函数/方法的函数体。签名、参数名、返回类型都不参与匹配
 * （这就是 0.8.191 那个「参数名一改就假红」的修法）：
 *
 * - `private emitTransient(event: AgentEvent): void { … }`
 * - `function emitTransient(session, payload) { … }`
 * - `const emitTransient = (session, payload) => { … }`
 * - `const handleAgentEvent = useCallback((event: AgentEvent) => { … }, [...])`
 *
 * 方法体的起点是**第一个括号深度为 0 的 `{`**，或任意一个紧跟 `=>` 的 `{`（后者是
 * `useCallback(...)` 包裹的 hook 回调）。匹配要求 `name` 前面不是 `.` 或标识符字符，
 * 所以 `this.emitTransient(`（调用点）不会被当成定义。
 */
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
      else if (char === ";" && depth === 0) break; // 表达式体箭头函数 / 只有声明
      else if (char === "{") {
        const arrowBody = />\s*$/.test(code.slice(Math.max(0, index - 8), index));
        if (depth !== 0 && !arrowBody) continue; // 参数里的类型字面量 / 对象参数
        const body = matchBrace(code, index);
        if (body) bodies.push(body);
        break;
      }
    }
  }
  return bodies;
}

/** `bufferReplayEvent(...)` / `this.recordRuntimeEvent(...)` 这类**调用**。 */
const REPLAY_CALL = /(?<![\w$])(bufferReplayEvent|recordRuntimeEvent|sequenceEvent)\s*\(/;

/** `this.emit(...)` 的**调用**（`this.emitTransient(` 不匹配：`(` 必须紧跟 `emit`）。 */
const PLAIN_EMIT_CALL = /this\.emit\s*\(/;

/* ------------------------------------------------------------------------- *
 * ① 行为：控制面事件进不了流式状态
 * ------------------------------------------------------------------------- */

test("M1 行为侧：控制面事件不把 idle 翻成 running，也不产生流动作", () => {
  for (const event of [
    { type: "subagent_activity", reason: "jobs-changed" },
    { type: "subagent_activity", reason: "async-complete", runId: "run-1" },
    { type: "subagent_child_status", runId: "run-1", childId: "c-1", status: "running" },
  ]) {
    for (const [label, state] of [
      ["idle", INITIAL_AGENT_EVENT_STATE],
      [
        "running",
        { ...INITIAL_AGENT_EVENT_STATE, runtime: "running", phase: { kind: "waiting_model" } },
      ],
    ]) {
      const result = reduceAgentEvent(state, event, MODEL_CONTEXT);
      assert.deepEqual(result.patch, {}, `${event.type}/${event.reason ?? ""} from ${label}`);
      assert.equal(result.streamAction, undefined, `${event.type} 不能驱动流`);
      // 唯一的副作用是把事件交给控制面（面板自己决定怎么用）。
      assert.deepEqual(result.effects.map((effect) => effect.type), ["delegate-subagent"]);
    }
  }
});

test("M2 行为侧：只有控制面事件被列出（不是所有 subagent 前缀都豁免）", () => {
  assert.equal(isSubagentControlEvent("subagent_activity"), true);
  assert.equal(isSubagentControlEvent("subagent_child_status"), true);
  // 这条是护栏本身：一旦有人把 `subagent_*` 整体加进豁免集，stall 自愈就废了。
  for (const type of ["subagent_runs", "subagent_control_event", "message_update", "heartbeat", "agent_settled"]) {
    assert.equal(isSubagentControlEvent(type), false, type);
  }
});

/* ------------------------------------------------------------------------- *
 * ② 源码工具自检（不碰仓库文件：上面那套匹配本身要被钉住）
 * ------------------------------------------------------------------------- */

test("去注释 + 按调用形态匹配：注释里提到 replay 不算，真正的调用才算", () => {
  const commented = stripComments(`
    private emitTransient(event) {
      // 故意不调用 bufferReplayEvent() / recordRuntimeEvent()，见 M1。
      /* 也不要 this.sequenceEvent() */
      for (const l of this.listeners) l(event);
    }
  `);
  const bodies = extractFunctionBodies(commented, "emitTransient");
  assert.equal(bodies.length, 1);
  assert.doesNotMatch(bodies[0], REPLAY_CALL, "注释里的名字不是调用");
  assert.match(bodies[0], /this\.listeners/, "投递本身还在");

  const polluted = stripComments(`
    private emitTransient(payload) {
      this.bufferReplayEvent(payload);
      this.recordRuntimeEvent(payload);
    }
  `);
  assert.match(extractFunctionBodies(polluted, "emitTransient")[0], REPLAY_CALL, "真调用必须被抓到");

  // 抽成模块级 helper 之后，接收者从 `this` 变成参数 —— 污染不会因此消失。
  const moved = stripComments(`
    function emitTransient(session, payload) {
      session.recordRuntimeEvent(payload);
      for (const l of session.listeners) l(payload);
    }
  `);
  const movedBodies = extractFunctionBodies(moved, "emitTransient");
  assert.equal(movedBodies.length, 1, "模块级定义同样能找到");
  assert.match(movedBodies[0], REPLAY_CALL);

  // 参数改名 / 局部变量改名不影响提取（旧守卫锚死在 `wireEvent` 字面量上）。
  const renamed = stripComments(`
    const emitTransient = (session, payload) => {
      for (const l of session.listeners) l(payload);
    };
  `);
  assert.equal(extractFunctionBodies(renamed, "emitTransient").length, 1);
});

test("客户端守卫的等价写法不被误报：内联条件与早退两种形态都算「建立了排除」", () => {
  const inline = stripComments(`
    const handleAgentEvent = useCallback((event) => {
      if (event.type !== "heartbeat" && !isSubagentControlEvent(event.type)) {
        lastStreamActivityAtRef.current = Date.now();
      }
    }, []);
  `);
  const earlyReturn = stripComments(`
    const handleAgentEvent = useCallback((event) => {
      if (isSubagentControlEvent(event.type)) return;
      if (event.type === "heartbeat") return;
      lastStreamActivityAtRef.current = Date.now();
    }, []);
  `);
  for (const [label, code] of [["inline", inline], ["early-return", earlyReturn]]) {
    const body = extractFunctionBodies(code, "handleAgentEvent")[0];
    assert.ok(body, label);
    assert.equal(body.split("lastStreamActivityAtRef.current =").length - 1, 1, label);
    const at = body.indexOf("lastStreamActivityAtRef.current =");
    assert.ok(body.indexOf("isSubagentControlEvent(") >= 0 && body.indexOf("isSubagentControlEvent(") < at, label);
    assert.ok(body.indexOf("heartbeat") >= 0 && body.indexOf("heartbeat") < at, label);
  }
});

/* ------------------------------------------------------------------------- *
 * ③ 接线：源码里那两处调用点还在
 * ------------------------------------------------------------------------- */

const libDir = here;
const hooksDir = join(here, "..", "hooks");
const rpcSource = stripComments(readFileSync(join(libDir, "rpc-manager.ts"), "utf8"));
const sessionSource = stripComments(readFileSync(join(hooksDir, "useAgentSession.ts"), "utf8"));

/** `lib/` 下除测试之外的所有 TS 文件 —— `emitTransient()` 允许搬走，但不能消失。 */
const LIB_SOURCES = readdirSync(libDir)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts"))
  .map((name) => ({ name, code: stripComments(readFileSync(join(libDir, name), "utf8")) }));

/** `emitTransient` 的**定义**前缀（把它们从“调用点”里剔除）。 */
const DEFINITION_PREFIX = /\b(private|public|protected|static|function|const|let|var|async)\s+$/;

/** 取源码里所有 `emitTransient(` / `this.emitTransient(` **调用**的位置。 */
function emitTransientCallSites(code) {
  const sites = [];
  for (const match of code.matchAll(/(?<![\w$])(?:this\.)?emitTransient\s*\(/g)) {
    const before = code.slice(Math.max(0, match.index - 24), match.index);
    if (DEFINITION_PREFIX.test(before)) continue;
    sites.push(match.index);
  }
  return sites;
}

test("M1 接线侧①：emitTransient() 的函数体里没有任何 replay / 运行计时**调用**", () => {
  const definitions = LIB_SOURCES
    .map(({ name, code }) => ({ name, bodies: extractFunctionBodies(code, "emitTransient") }))
    .filter(({ bodies }) => bodies.length > 0);

  assert.ok(
    definitions.length > 0,
    "找不到 emitTransient() 的定义：它被改名/删掉了 —— 那条路径必须仍然存在（只允许搬家）",
  );

  for (const { name, bodies } of definitions) {
    for (const body of bodies) {
      // 这三件事正是 `emit()` 做的事，也正是「瞬态」这个词的全部含义。
      assert.doesNotMatch(body, REPLAY_CALL, `${name}：瞬态事件不能进 replay 环 / 刷新运行计时（M1 回归）`);
    }
  }

  // 投递必须仍然发生（否则控制面彻底静默，比回归更糟）。这条故意宽松：
  // `this.listeners` 与 `session.listeners` 都算，它防的是"整条投递路径消失"。
  assert.ok(
    definitions.some(({ name, bodies }) => {
      const source = LIB_SOURCES.find((entry) => entry.name === name)?.code ?? "";
      return bodies.some((body) => /listeners/.test(body)) || /listeners/.test(source);
    }),
    "emitTransient 必须仍然把事件交给监听者",
  );
});

test("M1 接线侧②：控制总线的 emit 转发点必须是 emitTransient（不是 emit，也不夹带 replay）", () => {
  const bodies = extractFunctionBodies(rpcSource, "attachSubagentControl");
  assert.equal(bodies.length, 1, "attachSubagentControl 必须存在且只有一个定义（控制面的唯一接线点）");
  const body = bodies[0];

  // ① 那个 `emit` 回调必须走 `emitTransient(`（`this.emitTransient(` 与模块级
  //    `emitTransient(this, …)` 两种形态都算：搬家不应让守卫假红）。
  assert.match(body, /(?<![\w$])(?:this\.)?emitTransient\s*\(/, "转发点必须是 emitTransient");

  // ② 同一个块里不许出现 `this.emit(`：把污染挪到**调用点**（审计 R6 的 A4，旧守卫
  //    在这里 6/6 全绿）也会被这条抓到。
  assert.doesNotMatch(body, PLAIN_EMIT_CALL, "控制总线不能走带 replay 环的 emit()");

  // ③ 同一个块里也不许出现 replay / 运行计时的调用（A4 的另一种写法）。
  assert.doesNotMatch(body, REPLAY_CALL, "控制总线的转发点不能夹带 replay / record");

  // ④ 所有转发点必须都在这个块里：新增一处转发就拿不到这条保护，守卫必须随之更新。
  const bodyStart = rpcSource.indexOf(body);
  const bodyEnd = bodyStart + body.length;
  const outside = emitTransientCallSites(rpcSource).filter((index) => index < bodyStart || index > bodyEnd);
  assert.deepEqual(outside, [], "emitTransient 的调用点必须全在 attachSubagentControl 里（新增转发点请补进本守卫）");

  // 对照：`emit()` 仍然是那条带 replay 环的路径（防止有人把两件事合并成一条
  // 「更简单」的路径）。
  const emitBodies = extractFunctionBodies(rpcSource, "emit");
  assert.ok(emitBodies.some((block) => REPLAY_CALL.test(block)), "emit() 必须仍然是带 replay 环的那条路径");
});

test("M2 接线侧：handleAgentEvent 里更新 lastStreamActivityAtRef 之前必须排除控制面事件", () => {
  const bodies = extractFunctionBodies(sessionSource, "handleAgentEvent");
  assert.equal(bodies.length, 1, "handleAgentEvent 必须存在且只有一个定义");
  const body = bodies[0];
  const assignment = "lastStreamActivityAtRef.current =";
  assert.equal(
    body.split(assignment).length - 1,
    1,
    "handleAgentEvent 里应只有一处 lastStreamActivityAtRef 赋值",
  );
  const at = body.indexOf(assignment);

  // 只要求"在赋值之前出现过"，不管它是内联条件、局部布尔还是早退 ——
  // `isControl` / `streamActivityEvent` 这类等价写法都不会误报，删掉排除则必红。
  const controlGuard = body.indexOf("isSubagentControlEvent(");
  assert.ok(
    controlGuard >= 0 && controlGuard < at,
    "M2 回归：控制面事件会续命 25 s stall 自愈（排除必须在赋值之前）",
  );
  // heartbeat 一直是被排除的，同样按"出现位置"断言。
  const heartbeat = body.indexOf("heartbeat");
  assert.ok(heartbeat >= 0 && heartbeat < at, "heartbeat 仍然被排除在 stall 时钟之外");
});

test("M2 接线侧：isSubagentControlEvent 在 useAgentSession 里真的被 import", () => {
  assert.match(
    sessionSource,
    /import\s*\{[^}]*isSubagentControlEvent[^}]*\}\s*from\s*"@\/lib\/subagent-control"/,
    "删掉 import 就等于删掉那半条护栏（eslint 也只是 warning）",
  );
});
