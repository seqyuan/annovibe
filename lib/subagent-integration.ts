/**
 * pi-subagents 控制链路的**唯一装配点**：全仓库只有这里 `createEventBus()`，
 * 也只有这里决定 `resourceLoaderOptions.eventBus` 用哪条总线。
 *
 * 为什么必须唯一：pi-subagents 在扩展激活时把 bridge 注册到**它拿到的那条 bus**
 * （`src/extension/index.js:684` `registerSubagentRpcBridge({ events: pi.events, … })`，
 * 而 `pi.events` 就是 resource-loader 的 `eventBus`，`resource-loader.js:248`
 * `this.eventBus = options.eventBus ?? createEventBus()`）。bridge 用自己扩展实例的
 * `state.lastUiContext` 回答请求。于是：
 *
 * - **同一会话出现两个 bridge**（= 两处注入同一条 bus，或同一 session 上起了两次
 *   services 却共用一条 bus）→ 一个请求收到**两条**应答。本地实测：同一条 bus 上建
 *   两次 `createAgentSessionServices`，发 1 个 `ping` 收到 **2** 条应答。
 *   传输层能靠「首条合法应答即退订」把重复应答吞掉，但**吞掉的是哪条不由你决定**。
 * - **不同会话共用一条 bus** → 会话 A 的 `ping/status` 可能被会话 B 的 bridge 应答
 *   （它回的是 B 的 run 列表和 B 的 `sessionId`），错得很安静。
 *
 * 所以生产路径的用法是**一个 wrapper 一条 bus**：
 *
 * ```ts
 * // lib/rpc-manager.ts —— 接线属 P1-2，本文件只预留接缝
 * const subagentBus = createSubagentBus();          // 每次 startRpcSession 新建
 * const services = await createAgentSessionServices({
 *   cwd, agentDir, settingsManager,
 *   resourceLoaderOptions: {
 *     ...subagentResourceLoaderOptions(subagentBus),  // ← 唯一注入点
 *     additionalSkillPaths: […],
 *     extensionFactories: […],
 *   },
 * });
 * // 客户端必须绑同一条 bus；wrapper 持有 { bus, client }，destroy() 时 client.dispose()。
 * const client = createSubagentRpcClient({ bus: subagentBus });
 * ```
 *
 * 也就是 `lib/rpc-manager.ts` 里 `createAgentSessionServices({ … })` 的
 * `resourceLoaderOptions` 对象（当前 `:1861` 起，`extensionFactories` 在 `:1863`）
 * 再多一个 `eventBus` 字段 —— **这是唯一允许出现 eventBus 的地方**。
 * 复核命令：`grep -rn "eventBus" lib/ app/ hooks/ components/ | grep -v test`，
 * 结果里除了本文件和 `lib/rpc-manager.ts` 的那一行，不应有第三处。
 *
 * `subagentResourceLoaderOptions()` 不传参时退化为**进程级共享 bus**：只为单会话/
 * 探针/测试准备，别在多会话线上路径用（理由见上）。它挂在 `globalThis` 上，
 * 这样 Next.js hot-reload 不会在同一个进程里造出第二条默认 bus。
 */

import { createEventBus } from "@earendil-works/pi-coding-agent";
import type { SubagentEventBus } from "./subagent-rpc-client";

export type { SubagentEventBus } from "./subagent-rpc-client";

export interface SubagentResourceLoaderOptions {
  eventBus: SubagentEventBus;
}

/**
 * 新建一条总线（每次调用都是新实例）。
 *
 * 一个 `AgentSessionWrapper` 一条：旧 wrapper 被 idle 淘汰 / 项目信任变化 / 插件
 * 重载替换时，旧 bridge 只留在那条**被丢弃的** bus 上，不会回头污染新会话。
 * 反过来复用同一条 bus 会留下一条无人 `invalidate` 的旧 bridge
 * （SDK 只在 newSession / fork / switchSession / reload 时 `runtime.invalidate()`
 * 退订扩展的 bus 订阅），于是重启后又变成「一个请求两条应答」。
 */
export function createSubagentBus(): SubagentEventBus {
  return createEventBus();
}

const GLOBAL_DEFAULT_BUS_KEY = "__annovibeSubagentDefaultBus" as const;
const globalForBus = globalThis as typeof globalThis & {
  __annovibeSubagentDefaultBus?: SubagentEventBus;
};

function defaultSubagentBus(): SubagentEventBus {
  const existing = globalForBus[GLOBAL_DEFAULT_BUS_KEY];
  if (existing) return existing;
  const created = createEventBus();
  globalForBus[GLOBAL_DEFAULT_BUS_KEY] = created;
  return created;
}

/**
 * 交给 `createAgentSessionServices({ resourceLoaderOptions: … })` 的那一小块。
 *
 * - 传入 `bus`（推荐 / 生产路径）：原样返回，**不**新建、**不**缓存；
 * - 省略 `bus`：复用进程级默认 bus（同一实例），只适合单会话或探针。
 */
export function subagentResourceLoaderOptions(
  bus?: SubagentEventBus,
): SubagentResourceLoaderOptions {
  return { eventBus: bus ?? defaultSubagentBus() };
}
