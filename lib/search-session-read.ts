import { closeSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { shouldStopSearch } from "./search-budget.ts";

export interface SearchJsonlEntry {
  type: string;
  id?: string;
  timestamp?: string;
  message?: unknown;
}

export interface SearchReadBudget {
  startedAt: number;
  now: () => number;
  /** 进入本文件前已扫描的会话数（不含本文件）。 */
  scannedSessions: number;
  maxMs?: number;
  maxSessions?: number;
}

function pushParsedLine(entries: SearchJsonlEntry[], line: string): void {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!text.trim()) return;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const record = parsed as { type?: unknown };
    if (typeof record.type !== "string") return;
    entries.push(parsed as SearchJsonlEntry);
  } catch {
    // 坏行跳过。
  }
}

export function consumeJsonlChunksUntilBudget(input: SearchReadBudget & {
  read: () => Buffer | null;
}): { entries: SearchJsonlEntry[]; stopped: boolean } {
  const decoder = new StringDecoder("utf8");
  const entries: SearchJsonlEntry[] = [];
  let pending = "";
  while (true) {
    if (shouldStopSearch({
      startedAt: input.startedAt,
      now: input.now(),
      scannedSessions: input.scannedSessions,
      maxMs: input.maxMs,
      maxSessions: input.maxSessions,
    })) {
      return { entries, stopped: true };
    }
    const chunk = input.read();
    if (!chunk) {
      pending += decoder.end();
      pushParsedLine(entries, pending);
      return { entries, stopped: false };
    }
    pending += decoder.write(chunk);
    let lineStart = 0;
    let newlineIndex = pending.indexOf("\n", lineStart);
    while (newlineIndex !== -1) {
      pushParsedLine(entries, pending.slice(lineStart, newlineIndex));
      lineStart = newlineIndex + 1;
      newlineIndex = pending.indexOf("\n", lineStart);
    }
    pending = pending.slice(lineStart);
  }
}

export function readSearchSessionFile(
  filePath: string,
  budget: SearchReadBudget,
  options?: { chunkBytes?: number },
): { entries: SearchJsonlEntry[]; stopped: boolean } {
  const chunkBytes = options?.chunkBytes ?? 64 * 1024;
  const fd = openSync(filePath, "r");
  try {
    return consumeJsonlChunksUntilBudget({
      ...budget,
      read: () => {
        const buf = Buffer.allocUnsafe(chunkBytes);
        const n = readSync(fd, buf, 0, chunkBytes, null);
        if (n === 0) return null;
        return buf.subarray(0, n);
      },
    });
  } finally {
    closeSync(fd);
  }
}
