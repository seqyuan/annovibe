/**
 * 会话用量汇总（P2b）。基准是**文件里所有 entry**，不是投影后、分页加载的 messages：
 *  - 漏算摘要调用（compaction / branch_summary 的 usage）会让「会话消耗」少算；
 *  - 按投影窗口求和会在压缩后回落、点 Load earlier 就变。
 * 全量 entry 求和因此**单调不减**、**不随分页窗口变化**。语义上它计入其他分支与已被
 * 压缩掉的历史——钱确实花了，面板标题据此写明。
 *
 * `sumSessionUsage` 是唯一求和定义（纯，unit-tested）。全量读取路径直接喂已解析的
 * entries；tail 路径用 `readSessionUsage` 的缓存扫描抽取 entry 后喂同一个函数，
 * 两条路不会在「怎么加」上漂移。
 */

import { readFileSync, statSync } from "fs";
import type { SessionEntry, Usage } from "./types.ts";

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface SessionUsageSummary {
  /** 所有 entry 的用量（含 assistant 消息、摘要、usage entry）。 */
  total: UsageTotals;
  /** 仅 compaction + branch_summary 的摘要用量（面板「其中摘要」行）。 */
  summary: UsageTotals;
}

function emptyTotals(): UsageTotals {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addUsage(totals: UsageTotals, usage: Usage | undefined): void {
  if (!usage) return;
  totals.input += usage.input ?? 0;
  totals.output += usage.output ?? 0;
  totals.cacheRead += usage.cacheRead ?? 0;
  totals.cacheWrite += usage.cacheWrite ?? 0;
}

function entryUsage(entry: SessionEntry): Usage | undefined {
  switch (entry.type) {
    case "message":
      return entry.message.role === "assistant" ? entry.message.usage : undefined;
    case "compaction":
    case "branch_summary":
      return entry.usage;
    case "usage":
      return entry.usage;
    default:
      return undefined;
  }
}

export function sumSessionUsage(entries: Iterable<SessionEntry>): SessionUsageSummary {
  const total = emptyTotals();
  const summary = emptyTotals();
  for (const entry of entries) {
    const usage = entryUsage(entry);
    if (!usage) continue;
    addUsage(total, usage);
    if (entry.type === "compaction" || entry.type === "branch_summary") {
      addUsage(summary, usage);
    }
  }
  return { total, summary };
}

export function usageTotalsNonZero(totals: UsageTotals): boolean {
  return totals.input + totals.output + totals.cacheRead + totals.cacheWrite > 0;
}

// ── 缓存文件扫描（tail 路径）─────────────────────────────────────────────────
// skeleton 读刻意不解析长行，拿不到 usage；这里单独扫一遍文件，但只对含 `"usage"`
// 的行做 JSON.parse（assistant / compaction / usage entry 才有该键），跳过巨大的
// 工具结果行。按 (mtime, size) 缓存：轮询命中缓存，只有文件变化才重扫。

interface UsageCacheItem {
  mtimeMs: number;
  size: number;
  summary: SessionUsageSummary;
}

const USAGE_CACHE_MAX = 32;
const usageCache = new Map<string, UsageCacheItem>();

export function readSessionUsage(filePath: string): SessionUsageSummary {
  let mtimeMs = 0;
  let size = 0;
  try {
    const st = statSync(filePath);
    mtimeMs = st.mtimeMs;
    size = st.size;
  } catch {
    return { total: emptyTotals(), summary: emptyTotals() };
  }
  const cached = usageCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.summary;
  }

  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return { total: emptyTotals(), summary: emptyTotals() };
  }
  const entries: SessionEntry[] = [];
  let start = 0;
  while (start < content.length) {
    let end = content.indexOf("\n", start);
    if (end === -1) end = content.length;
    const line = content.slice(start, end);
    start = end + 1;
    if (!line.includes('"usage"')) continue;
    try {
      const parsed = JSON.parse(line) as SessionEntry;
      if (parsed && typeof parsed === "object" && "type" in parsed) entries.push(parsed);
    } catch {
      /* 半行 / 损坏行：跳过，与 session-reader 的容错一致 */
    }
  }
  const summary = sumSessionUsage(entries);
  if (usageCache.size >= USAGE_CACHE_MAX) {
    const oldest = usageCache.keys().next().value;
    if (oldest !== undefined) usageCache.delete(oldest);
  }
  usageCache.set(filePath, { mtimeMs, size, summary });
  return summary;
}

/** 测试用：清空扫描缓存。 */
export function clearSessionUsageCache(): void {
  usageCache.clear();
}