/**
 * `GET /api/workbench/status?cwd=<abs path>` —— 侧栏工作台状态条的唯一数据源。
 *
 * 形状见 `docs/plans/2026-11-10-workbench-status-design-v2.md` §4：
 *
 * ```jsonc
 * { "automation": { "total": 3, "active": 2, "nextRunAt": "2026-11-11T01:00:00.000Z",
 *                   "lastStatus": "ok", "lastErrorCode": null, "overdue": false,
 *                   "lockHolder": "self" } | null,
 *   "environment": { "projectTrust": "not-required", "imGateway": "stopped" },
 *   "generatedAt": "2026-11-10T16:00:00.000Z" }
 * ```
 *
 * 四条纪律：
 *
 * 1. **数据最小化。** 不返回任务名、prompt、任务 cwd、会话 id、任何路径。
 *    `~/.pi/agent` 是"本应用可读、无脱敏出口"的目录（`lib/subagent-audit.ts` 的既有口径），
 *    所以这个端点只吐闭集枚举 + 一个时间戳。`scripts/api-smoke.mjs` 把这句话变成了断言：
 *    响应体里不许出现 `prompt` / `cwd` / `sessionId`。
 * 2. **拿不到就是 `unknown`，不是 500。** 没给 cwd、cwd 不合法、越界、读信任文件抛错
 *    全部落到 `"unknown"`（客户端渲染成 muted 的"信任状态未知"）。只有 `untrusted` 需要人动手。
 * 3. **授权只靠 `proxy.ts`。** `classifyApiPath()` 的默认分支就是 `session`，路由里不写第二套边界。
 *    这里只用一个**既有**的越界检查（`isProjectCwdAllowed()`，与 `/api/files` 同一套根）
 *    来决定要不要去读那个目录的信任状态 —— 那是数据源选择，不是新的授权层。
 * 4. **5 秒进程内缓存**，key 是 cwd：一台机器可能同时开好几个标签页，而信任状态与 IM 网关
 *    都不会在 5 秒内变脸。缓存挂 `globalThis`（模块级 Map 撑不过 HMR，见 `lib/rpc-manager.ts` 的
 *    `__piSessions`）。
 *
 * `automation` 是 `summarizeAutomationForStatus()` 的投影（`lib/automation-decisions.ts`）：
 * 七个字段，**没有**任务名 / prompt / 任务 cwd / 会话 id。读 `automations.json` 失败就当
 * 「没有观察到任何任务」（`null`），不 500 —— 状态条是看一眼就走的东西，一条坏文件不该让它
 * 变成红色错误块；真正的报错出口是 `GET /api/automations`（在那里 500 才有人能动手）。
 * 这里**不**懒启动 runner：两个启动点分别是 `instrumentation.ts` 与 `GET /api/automations`，
 * 在这里再开一个只会让「谁启动了 tick」多一种答案。
 */
import { NextRequest, NextResponse } from "next/server";
import { statSync } from "fs";
import { isAbsolute } from "path";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { isProjectCwdAllowed } from "@/lib/file-access";
import { readGatewayState } from "@/lib/im/config";
import { evaluateImGatewayStatus } from "@/lib/im/gateway-status";
import { readAutomationStore } from "@/lib/automation-store";
import { summarizeAutomationForStatus } from "@/lib/automation-decisions";
import { getAutomationLockHolder } from "@/lib/automation-runner";
import type { WorkbenchStatusResponse } from "@/lib/workbench-status";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 5_000;

interface CacheEntry {
  at: number;
  body: WorkbenchStatusResponse;
}

interface WorkbenchCacheGlobal {
  __annovibeWorkbenchStatus?: Map<string, CacheEntry>;
}

function statusCache(): Map<string, CacheEntry> {
  const store = globalThis as unknown as WorkbenchCacheGlobal;
  if (!store.__annovibeWorkbenchStatus) store.__annovibeWorkbenchStatus = new Map();
  return store.__annovibeWorkbenchStatus;
}

function normalizeCwd(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !isAbsolute(trimmed)) return null;
  try {
    if (!statSync(trimmed).isDirectory()) return null;
  } catch {
    return null;
  }
  return trimmed;
}

/** 与 `/api/project-trust` 的 `getProjectTrustStatus()` 同源，只是折叠成闭集。 */
function readProjectTrust(cwd: string | null): WorkbenchStatusResponse["environment"]["projectTrust"] {
  if (!cwd) return "unknown";
  try {
    const status = getProjectTrustStatus(cwd);
    if (status.requiresTrust === false) return "not-required";
    return status.trusted ? "trusted" : "untrusted";
  } catch {
    // 读信任文件失败 ≠ 未信任：说"未知"，让客户端渲染 muted。
    return "unknown";
  }
}

/** `running` / `stopped` / `stale` 是既有词表（`lib/im/gateway-status.ts`），不要发明 `unknown`。 */
function readImGateway(): WorkbenchStatusResponse["environment"]["imGateway"] {
  try {
    return evaluateImGatewayStatus(readGatewayState()).tone;
  } catch {
    return "stopped";
  }
}

/**
 * 任务侧投影（automation-design-v2 §14）。
 *
 * 读盘 / 解析 / 锁探测任何一步抛错都归 `null`（= 没有观察到任何任务）。`getAutomationLockHolder()`
 * 也是**现读盘**的（不读 `getState()` 的启动快照）：一个从未启动过 runner 的进程回答 `none`
 * 才是实话。
 */
function readAutomation(): WorkbenchStatusResponse["automation"] {
  try {
    const store = readAutomationStore();
    return summarizeAutomationForStatus(store.tasks, {
      lockHolder: getAutomationLockHolder(),
      nowMs: Date.now(),
    });
  } catch {
    return null;
  }
}

async function buildBody(cwd: string | null): Promise<WorkbenchStatusResponse> {
  // 越界 / 不存在的目录不去读它的信任状态：结论是"没观察到"，即 unknown。
  let trustedCwd = cwd;
  if (cwd && !(await isProjectCwdAllowed(cwd).catch(() => false))) trustedCwd = null;

  return {
    automation: readAutomation(),
    environment: {
      projectTrust: readProjectTrust(trustedCwd),
      imGateway: readImGateway(),
    },
    generatedAt: new Date().toISOString(),
  };
}

export async function GET(request: NextRequest) {
  const cwd = normalizeCwd(request.nextUrl.searchParams.get("cwd"));
  const key = cwd ?? "";
  const cache = statusCache();
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json(cached.body);
  }

  // 不做 400：一个不合法的 cwd 只是"不知道信任状态"，不是错误请求。
  const body = await buildBody(cwd);
  cache.set(key, { at: Date.now(), body });
  return NextResponse.json(body);
}
