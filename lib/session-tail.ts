/**
 * Tail read of a session JSONL file.
 *
 * The production scan always walks back to the file head. `skeletonSuffixIsEnough`
 * is a pure check used by tests to show that stopping at compaction drops an
 * earlier thinkingLevel; the scanner must not call it to stop.
 *
 * Imports stay limited to node:fs and the pi SDK so node:test can load this
 * file without a bundler.
 */

import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { realEntryId } from "./session-window.ts";
import {
  buildContextEntries,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const JSONL_CHUNK_BYTES = 256 * 1024;
/**
 * 让路节流阈值：8ms 约等于 60Hz 下的半帧，所以一次冷开的同步阻塞上限是
 * 「阈值 + 读一块（JSONL_CHUNK_BYTES）的时间」。实测本机 51MB 会话单次扫描
 * 100–130ms（整个 tail page 约 190ms），同步跑会把 Next 的单线程堵死这么久；
 * 让路只改变谁在用这段时间，不改变扫描结果。
 */
export const YIELD_AFTER_MS = 8;
export const SKELETON_INLINE_MAX_BYTES = 64 * 1024;
export const SKELETON_PREFIX_BYTES = 8 * 1024;
export const ALIGN_MAX_EXTRA = 40;
export const CONTEXT_PAGE_HARD_CAP = 200;

export const MAX_SKELETON_FILES = 16;
/** Cache budget for stripped skeletons (ids, offsets, short previews). */
export const MAX_SKELETON_BYTES = 8 * 1024 * 1024;
const SKELETON_PREVIEW_MAX = 160;

export interface BackwardLine {
  byteOffset: number;
  byteLength: number;
  /** Present only when the line is at most SKELETON_INLINE_MAX_BYTES. */
  bytes?: Buffer;
  /** Longer lines: a valid UTF-8 prefix, at most SKELETON_PREFIX_BYTES. */
  prefix?: string;
}

export interface BackwardReadStats {
  bytesRead: number;
  fileSize: number;
  reachedStart: boolean;
  maxRetainedBytes: number;
  chunkBytes: number;
  /** 让路次数。`readLinesBackwardSync` 恒为 0；不参与任何预算判断。 */
  yields?: number;
}

export interface EntrySkeleton {
  byteOffset: number;
  byteLength: number;
  id: string;
  parentId: string | null;
  type: string;
  timestamp: string;
  role?: string;
  firstKeptEntryId?: string;
  hasSystemMessage?: boolean;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
  customType?: string;
  name?: string;
  fromId?: string;
  /** Full JSON.parse result. Absent for deferred long lines and for cached copies. */
  entry?: SessionEntry;
  deferredBody: boolean;
  /**
   * At most 160 characters of message text. Used for firstMessage and tree
   * labels only — never copied into SDK message content.
   */
  preview?: string;
  /** Bytes this stripped skeleton contributes to the cache budget. */
  retainedBytes?: number;
}

export interface SkeletonReadStats extends BackwardReadStats {
  bodyBytesParsed: number;
}

export interface SessionHeaderFields {
  id?: string;
  cwd?: string;
  timestamp?: string;
  parentSession?: string;
}

export interface SkeletonRead {
  /** File order, oldest first. The session header is not included. */
  skeletons: EntrySkeleton[];
  header: SessionHeaderFields | null;
  name?: string;
  fallback: boolean;
  stats: SkeletonReadStats;
}

export interface ScanResult {
  fields: Record<string, string | null>;
  message: Record<string, string | null>;
  ended: boolean;
}

type LooseMessage = {
  role?: string;
  content?: unknown;
  timestamp?: number;
  summary?: string;
  customType?: string;
  display?: boolean;
};

export interface ResolveTailInput {
  filePath: string;
  cachedFull?: {
    messages: LooseMessage[];
    entryIds: string[];
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
    compactions?: { entryId: string; shadowedCount: number }[];
  } | null;
  offset: number;
  limit: number;
  mapMessage?: (message: LooseMessage) => LooseMessage;
  chunkBytes?: number;
  /** 让路节流（ms）。未设置时用 `YIELD_AFTER_MS`；测试用 0 强制每块让路。 */
  yieldAfterMs?: number;
  leafId?: string | null;
  /** 与 cachedFull 对应的叶子。请求了另一支叶子时不能切片这份缓存。 */
  cachedLeafId?: string | null;
}

export interface ResolveTailResult {
  messages: LooseMessage[];
  entryIds: string[];
  totalMessages: number;
  hasMore: boolean;
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
  compactions?: { entryId: string; shadowedCount: number }[];
  skeletons: EntrySkeleton[];
  /** Shallow copies for buildTree. Empty when the caller already has a tree. */
  treeEntries: SessionEntry[];
  name?: string;
  header: SessionHeaderFields | null;
  firstMessage: string;
  leafId: string | null;
  stats: SkeletonReadStats;
  cacheWrite: "none";
  source: "full-cache" | "skeleton-cache" | "scan" | "fallback";
}

type Carry = { buf: Buffer; offset: number };
type AbsorbResult =
  | { type: "continue" }
  | { type: "stop" }
  | { type: "huge"; lineEnd: number };

const ROOT_KEYS = new Set([
  "type", "id", "parentId", "timestamp", "firstKeptEntryId",
  "provider", "modelId", "thinkingLevel", "customType", "name", "fromId",
]);
const MESSAGE_KEYS = new Set(["role", "provider", "model", "toolCallId"]);

/** Longest prefix of `buf[0..maxBytes)` that round-trips as UTF-8. */
export function utf8Prefix(buf: Buffer, maxBytes: number): string {
  const end = Math.max(0, Math.min(buf.length, maxBytes));
  const limit = Math.max(0, end - 3);
  for (let cut = end; cut >= limit; cut -= 1) {
    const slice = buf.subarray(0, cut);
    const text = slice.toString("utf8");
    if (Buffer.from(text).equals(slice)) return text;
  }
  return "";
}

function lastNewline(buf: Buffer): number {
  for (let i = buf.length - 1; i >= 0; i -= 1) {
    if (buf[i] === 0x0a) return i;
  }
  return -1;
}

/** 每读完一块就是一个让路点。调用方决定这个点要不要 `await`。 */
type BackwardScanStep = "chunk";

/**
 * 倒读的扫描循环本体，每读完一块 `yield` 一次。
 *
 * 一份实现、两个外壳：同步版直接 `next()`，异步版在让路点上 `await setImmediate()`。
 * 同步替身若自己再抄一遍 absorb / 巨行逻辑，两份迟早会漂（行边界与摘要解析都不好测）。
 * `onLine` 保持同步：文件可能在扫描途中被写，逐行异步化会让「同一行的字节」失去同一时刻的含义。
 */
function* scanBackwardSteps(
  filePath: string,
  onLine: (line: BackwardLine) => "stop" | "continue",
  options?: { chunkBytes?: number },
): Generator<BackwardScanStep, BackwardReadStats, void> {
  const chunkBytes = options?.chunkBytes ?? JSONL_CHUNK_BYTES;
  const fd = openSync(filePath, "r");
  let maxRetainedBytes = 0;
  const note = (size: number) => {
    if (size > maxRetainedBytes) maxRetainedBytes = size;
  };
  try {
    const fileSize = fstatSync(fd).size;
    const finish = (bytesRead: number, reachedStart: boolean): BackwardReadStats => ({
      bytesRead,
      fileSize,
      reachedStart,
      maxRetainedBytes,
      chunkBytes,
    });
    if (fileSize === 0) return finish(0, true);

    let bytesRead = 0;
    let cursor = fileSize;
    let carry: Carry = { buf: Buffer.alloc(0), offset: fileSize };

    const emitHuge = (lineStart: number, lineEnd: number): "stop" | "continue" => {
      const byteLength = lineEnd - lineStart;
      if (byteLength <= 0) return "continue";
      const len = Math.min(SKELETON_PREFIX_BYTES, byteLength);
      const buf = Buffer.alloc(len);
      note(buf.length);
      if (len > 0) readSync(fd, buf, 0, len, lineStart);
      return onLine({
        byteOffset: lineStart,
        byteLength,
        prefix: utf8Prefix(buf, len),
      });
    };

    const emitSmall = (offset: number, bytes: Buffer): "stop" | "continue" => {
      if (bytes.length === 0) return "continue";
      if (bytes.length > SKELETON_INLINE_MAX_BYTES) return emitHuge(offset, offset + bytes.length);
      const copy = Buffer.from(bytes);
      note(copy.length);
      return onLine({ byteOffset: offset, byteLength: copy.length, bytes: copy });
    };

    const absorb = (data: Buffer, dataOffset: number): AbsorbResult => {
      const nl = lastNewline(data);
      if (nl < 0) {
        const combinedLen = data.length + carry.buf.length;
        if (combinedLen > SKELETON_INLINE_MAX_BYTES) {
          return { type: "huge", lineEnd: carry.offset + carry.buf.length };
        }
        const combined = data.length === 0
          ? carry.buf
          : carry.buf.length === 0
            ? data
            : Buffer.concat([data, carry.buf]);
        note(combined.length);
        carry = { buf: combined, offset: dataOffset };
        return { type: "continue" };
      }

      const frag = data.subarray(nl + 1);
      const lineLen = frag.length + carry.buf.length;
      const lineStart = dataOffset + nl + 1;
      const lineEnd = carry.offset + carry.buf.length;
      if (lineLen > SKELETON_INLINE_MAX_BYTES) {
        if (emitHuge(lineStart, lineEnd) === "stop") return { type: "stop" };
      } else if (lineLen > 0) {
        const line = frag.length === 0
          ? carry.buf
          : carry.buf.length === 0
            ? frag
            : Buffer.concat([frag, carry.buf]);
        if (frag.length > 0 && carry.buf.length > 0) note(line.length);
        if (emitSmall(lineStart, line) === "stop") return { type: "stop" };
      }

      let segEnd = nl;
      for (let i = nl - 1; i >= 0; i -= 1) {
        if (data[i] !== 0x0a) continue;
        const seg = data.subarray(i + 1, segEnd);
        const segOff = dataOffset + i + 1;
        if (seg.length > SKELETON_INLINE_MAX_BYTES) {
          if (emitHuge(segOff, dataOffset + segEnd) === "stop") return { type: "stop" };
        } else if (emitSmall(segOff, seg) === "stop") {
          return { type: "stop" };
        }
        segEnd = i;
      }

      const left = data.subarray(0, segEnd);
      if (left.length > SKELETON_INLINE_MAX_BYTES) {
        return { type: "huge", lineEnd: dataOffset + left.length };
      }
      const copy = Buffer.from(left);
      note(copy.length);
      carry = { buf: copy, offset: dataOffset };
      return { type: "continue" };
    };

    function* scanHuge(
      lineEnd: number,
    ): Generator<BackwardScanStep, { stop: boolean; reachedStart: boolean }, void> {
      while (cursor > 0) {
        const readLen = Math.min(chunkBytes, cursor);
        const start = cursor - readLen;
        const chunk = Buffer.alloc(readLen);
        note(chunk.length);
        const n = readSync(fd, chunk, 0, readLen, start);
        bytesRead += n;
        if (n !== readLen) throw new Error(`short read of ${filePath}`);
        cursor = start;
        yield "chunk";
        const nl = lastNewline(chunk);
        if (nl < 0) {
          if (cursor === 0) {
            const decision = emitHuge(0, lineEnd);
            return { stop: decision === "stop", reachedStart: true };
          }
          continue;
        }
        const lineStart = start + nl + 1;
        if (emitHuge(lineStart, lineEnd) === "stop") return { stop: true, reachedStart: false };
        carry = { buf: Buffer.alloc(0), offset: start + nl };
        const left = chunk.subarray(0, nl);
        const absorbed = absorb(left, start);
        if (absorbed.type === "stop") return { stop: true, reachedStart: cursor === 0 && carry.buf.length === 0 };
        if (absorbed.type === "huge") {
          const nested = yield* scanHuge(absorbed.lineEnd);
          return nested;
        }
        return { stop: false, reachedStart: false };
      }
      const decision = emitHuge(0, lineEnd);
      return { stop: decision === "stop", reachedStart: true };
    }

    while (cursor > 0) {
      const readLen = Math.min(chunkBytes, cursor);
      const start = cursor - readLen;
      const chunk = Buffer.alloc(readLen);
      note(chunk.length);
      const n = readSync(fd, chunk, 0, readLen, start);
      bytesRead += n;
      if (n !== readLen) throw new Error(`short read of ${filePath}`);
      cursor = start;
      yield "chunk";
      const absorbed = absorb(chunk, start);
      while (absorbed.type === "huge") {
        const lineEnd = absorbed.lineEnd;
        carry = { buf: Buffer.alloc(0), offset: cursor };
        if (cursor === 0) {
          emitHuge(0, lineEnd);
          return finish(bytesRead, true);
        }
        const scanned = yield* scanHuge(lineEnd);
        if (scanned.stop || scanned.reachedStart) return finish(bytesRead, scanned.reachedStart);
        break;
      }
      if (absorbed.type === "stop") return finish(bytesRead, false);
    }

    if (carry.buf.length > 0) {
      const decision = carry.buf.length > SKELETON_INLINE_MAX_BYTES
        ? emitHuge(carry.offset, carry.offset + carry.buf.length)
        : emitSmall(carry.offset, carry.buf);
      if (decision === "stop") return finish(bytesRead, true);
    }
    return finish(bytesRead, true);
  } finally {
    closeSync(fd);
  }
}

/**
 * 倒读一行行 JSONL，直到 `onLine` 返回 "stop" 或走回文件头。
 *
 * 冷开大会话（50MB 级）时这趟扫描读的是整份文件，所以要分片让路：累计经过
 * `YIELD_AFTER_MS` 就让一次事件循环，别的请求才能插进来。让路不改变结果 ——
 * 仍然一路走到文件头（见文件头注释：在 compaction 停会丢更早的 thinkingLevel）。
 */
export async function readLinesBackward(
  filePath: string,
  onLine: (line: BackwardLine) => "stop" | "continue",
  options?: { chunkBytes?: number; yieldAfterMs?: number },
): Promise<BackwardReadStats> {
  const yieldAfterMs = options?.yieldAfterMs ?? YIELD_AFTER_MS;
  const scan = scanBackwardSteps(filePath, onLine, options);
  let yields = 0;
  let lastYieldAt = Date.now();
  for (;;) {
    const step = scan.next();
    if (step.done) return { ...step.value, yields };
    // 0 等价于「每块都让路」，测试用它在小 fixture 上把让路路径跑满。
    if (Date.now() - lastYieldAt < yieldAfterMs) continue;
    yields += 1;
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    lastYieldAt = Date.now();
  }
}

/**
 * `readLinesBackward` 的同步版，只有 `lib/subagent-timeline.ts` 用：子 agent 时间线
 * 有 4MB 读预算、通常读一块 256KB 就停，让路没有收益。**不要**拿它扫整份会话文件
 * （能到 50MB，那正是必须让路的读法）。
 */
export function readLinesBackwardSync(
  filePath: string,
  onLine: (line: BackwardLine) => "stop" | "continue",
  options?: { chunkBytes?: number },
): BackwardReadStats {
  const scan = scanBackwardSteps(filePath, onLine, options);
  for (;;) {
    const step = scan.next();
    if (step.done) return { ...step.value, yields: 0 };
  }
}

export function scanTopLevelFields(prefix: string): ScanResult {
  const fields: Record<string, string | null> = {};
  const message: Record<string, string | null> = {};
  const n = prefix.length;
  let i = 0;
  let depth = 0;
  let expect: "value" | "key" | "colon" | "comma" = "value";
  let key = "";
  const container: Array<"object" | "array"> = [];
  const objectKey: string[] = [];
  let ended = false;
  let truncated = false;

  const skipWs = () => {
    while (i < n) {
      const c = prefix[i];
      if (c !== " " && c !== "\n" && c !== "\r" && c !== "\t") break;
      i += 1;
    }
  };

  const parseString = (): { ok: true; value: string } | { ok: false } => {
    if (prefix[i] !== '"') return { ok: false };
    i += 1;
    let out = "";
    while (i < n) {
      const c = prefix[i];
      if (c === "\\") {
        if (i + 1 >= n) return { ok: false };
        const esc = prefix[i + 1];
        if (esc === "u") {
          if (i + 6 > n) return { ok: false };
          const hex = prefix.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return { ok: false };
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 6;
          continue;
        }
        const map: Record<string, string> = {
          '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t",
        };
        out += esc in map ? map[esc] : esc;
        i += 2;
        continue;
      }
      if (c === '"') {
        i += 1;
        return { ok: true, value: out };
      }
      out += c;
      i += 1;
    }
    return { ok: false };
  };

  const record = (value: string | null) => {
    if (depth === 1 && container[0] === "object" && ROOT_KEYS.has(key)) {
      fields[key] = value;
    } else if (
      depth === 2
      && container[1] === "object"
      && objectKey[2] === "message"
      && MESSAGE_KEYS.has(key)
    ) {
      message[key] = value;
    }
  };

  while (i < n && !truncated && !ended) {
    skipWs();
    if (i >= n) {
      truncated = true;
      break;
    }
    const c = prefix[i];
    if (expect === "key") {
      if (c === "}") {
        i += 1;
        depth -= 1;
        container.pop();
        expect = "comma";
        if (depth === 0) ended = true;
        continue;
      }
      const parsed = parseString();
      if (!parsed.ok) {
        truncated = true;
        break;
      }
      key = parsed.value;
      expect = "colon";
      continue;
    }
    if (expect === "colon") {
      if (c !== ":") {
        truncated = true;
        break;
      }
      i += 1;
      expect = "value";
      continue;
    }
    if (expect === "comma") {
      if (c === ",") {
        i += 1;
        expect = container[depth - 1] === "array" ? "value" : "key";
        continue;
      }
      if ((c === "}" && container[depth - 1] === "object") || (c === "]" && container[depth - 1] === "array")) {
        i += 1;
        depth -= 1;
        container.pop();
        expect = "comma";
        if (depth === 0) ended = true;
        continue;
      }
      truncated = true;
      break;
    }

    if (c === "{") {
      if (depth === 1 && key === "systemMessage") fields.systemMessage = "1";
      objectKey[depth + 1] = key;
      depth += 1;
      container.push("object");
      i += 1;
      expect = "key";
      continue;
    }
    if (c === "[") {
      depth += 1;
      container.push("array");
      i += 1;
      expect = "value";
      continue;
    }
    if (c === "}" || c === "]") {
      const kind = c === "}" ? "object" : "array";
      if (depth === 0 || container[depth - 1] !== kind) {
        truncated = true;
        break;
      }
      i += 1;
      depth -= 1;
      container.pop();
      expect = "comma";
      if (depth === 0) ended = true;
      continue;
    }

    if (c === '"') {
      const parsed = parseString();
      if (!parsed.ok) {
        truncated = true;
        break;
      }
      record(parsed.value);
      expect = "comma";
      continue;
    }
    if (prefix.startsWith("null", i) && i + 4 <= n) {
      i += 4;
      record(null);
      expect = "comma";
      continue;
    }
    if (prefix.startsWith("true", i) && i + 4 <= n) {
      i += 4;
      expect = "comma";
      continue;
    }
    if (prefix.startsWith("false", i) && i + 5 <= n) {
      i += 5;
      expect = "comma";
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      i += 1;
      while (i < n && /[0-9eE+.\-]/.test(prefix[i])) i += 1;
      if (i === n) {
        truncated = true;
        break;
      }
      expect = "comma";
      continue;
    }
    truncated = true;
    break;
  }

  if (!ended) truncated = true;
  return { fields, message, ended: ended && !truncated };
}

function headerFromParsed(parsed: Record<string, unknown>): SessionHeaderFields | null {
  if (parsed.type !== "session") return null;
  return {
    id: typeof parsed.id === "string" ? parsed.id : undefined,
    cwd: typeof parsed.cwd === "string" ? parsed.cwd : undefined,
    timestamp: typeof parsed.timestamp === "string" ? parsed.timestamp : undefined,
    parentSession: typeof parsed.parentSession === "string" ? parsed.parentSession : undefined,
  };
}

function skeletonFromParsed(parsed: Record<string, unknown>, offset: number, byteLength: number): EntrySkeleton | null {
  if (typeof parsed.id !== "string" || typeof parsed.type !== "string") return null;
  const sk: EntrySkeleton = {
    byteOffset: offset,
    byteLength,
    id: parsed.id,
    parentId: typeof parsed.parentId === "string" ? parsed.parentId : null,
    type: parsed.type,
    timestamp: typeof parsed.timestamp === "string" ? parsed.timestamp : "",
    deferredBody: false,
    entry: parsed as unknown as SessionEntry,
  };
  if (parsed.type === "message" && parsed.message && typeof parsed.message === "object") {
    const message = parsed.message as { role?: unknown; provider?: unknown; model?: unknown };
    if (typeof message.role === "string") sk.role = message.role;
    if (message.role === "assistant") {
      if (typeof message.provider === "string") sk.provider = message.provider;
      if (typeof message.model === "string") sk.modelId = message.model;
    }
  }
  if (parsed.type === "compaction") {
    if (typeof parsed.firstKeptEntryId === "string") sk.firstKeptEntryId = parsed.firstKeptEntryId;
    sk.hasSystemMessage = parsed.systemMessage != null;
  }
  if (parsed.type === "thinking_level_change" && typeof parsed.thinkingLevel === "string") {
    sk.thinkingLevel = parsed.thinkingLevel;
  }
  if (parsed.type === "model_change") {
    if (typeof parsed.provider === "string") sk.provider = parsed.provider;
    if (typeof parsed.modelId === "string") sk.modelId = parsed.modelId;
  }
  if (typeof parsed.customType === "string") sk.customType = parsed.customType;
  if (typeof parsed.name === "string") sk.name = parsed.name;
  if (typeof parsed.fromId === "string") sk.fromId = parsed.fromId;
  return sk;
}

function longLineNeedsFallback(scan: ScanResult): boolean {
  const type = scan.fields.type;
  const id = scan.fields.id;
  if (typeof type !== "string" || !type || typeof id !== "string" || !id) return true;
  if (type === "message" && typeof scan.message.role !== "string") return true;
  if (type === "compaction" && typeof scan.fields.firstKeptEntryId !== "string") return true;
  return false;
}

function skeletonFromScan(scan: ScanResult, offset: number, byteLength: number): EntrySkeleton | "header" | null {
  const type = scan.fields.type;
  if (type === "session") return "header";
  if (typeof type !== "string" || typeof scan.fields.id !== "string") return null;
  const sk: EntrySkeleton = {
    byteOffset: offset,
    byteLength,
    id: scan.fields.id,
    parentId: Object.prototype.hasOwnProperty.call(scan.fields, "parentId") ? scan.fields.parentId : null,
    type,
    timestamp: scan.fields.timestamp ?? "",
    deferredBody: true,
    role: scan.message.role ?? undefined,
    firstKeptEntryId: scan.fields.firstKeptEntryId ?? undefined,
    hasSystemMessage: scan.fields.systemMessage === "1",
    thinkingLevel: scan.fields.thinkingLevel ?? undefined,
    customType: scan.fields.customType ?? undefined,
    name: scan.fields.name ?? undefined,
    fromId: scan.fields.fromId ?? undefined,
  };
  if (type === "message" && scan.message.role === "assistant") {
    sk.provider = scan.message.provider ?? undefined;
    sk.modelId = scan.message.model ?? undefined;
  } else if (type === "model_change") {
    sk.provider = scan.fields.provider ?? undefined;
    sk.modelId = scan.fields.modelId ?? undefined;
  }
  return sk;
}

function headerFromScan(scan: ScanResult): SessionHeaderFields {
  return {
    id: typeof scan.fields.id === "string" ? scan.fields.id : undefined,
    cwd: undefined,
    timestamp: scan.fields.timestamp ?? undefined,
    parentSession: undefined,
  };
}

function readHeaderPrefix(
  filePath: string,
  fileSize: number,
  note: (size: number) => void,
): { bytesRead: number; header: SessionHeaderFields | null } {
  if (fileSize <= 0) return { bytesRead: 0, header: null };
  const len = Math.min(SKELETON_PREFIX_BYTES, fileSize);
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(len);
    note(buf.length);
    const n = readSync(fd, buf, 0, len, 0);
    const text = utf8Prefix(buf.subarray(0, n), n);
    const nl = text.indexOf("\n");
    if (nl < 0 && n < fileSize) {
      const scan = scanTopLevelFields(text);
      if (scan.fields.type === "session") return { bytesRead: n, header: headerFromScan(scan) };
      return { bytesRead: n, header: null };
    }
    const line = (nl >= 0 ? text.slice(0, nl) : text).trim();
    if (!line) return { bytesRead: n, header: null };
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      return { bytesRead: n, header: headerFromParsed(parsed) };
    } catch {
      return { bytesRead: n, header: null };
    }
  } finally {
    closeSync(fd);
  }
}

function sessionNameFromSkeletons(skeletons: readonly EntrySkeleton[]): string | undefined {
  for (let i = skeletons.length - 1; i >= 0; i -= 1) {
    if (skeletons[i].type !== "session_info") continue;
    const name = skeletons[i].name?.trim() ?? "";
    return name || undefined;
  }
  return undefined;
}

/**
 * Read every line back to the file head. Does not consult `skeletonSuffixIsEnough`.
 * A long line whose 8KB prefix lacks id/type/role/firstKeptEntryId sets `fallback`
 * and is not read into the heap.
 */
export async function readSessionSkeleton(
  filePath: string,
  options?: { chunkBytes?: number; yieldAfterMs?: number },
): Promise<SkeletonRead> {
  const newestFirst: EntrySkeleton[] = [];
  let header: SessionHeaderFields | null = null;
  let fallback = false;
  let bodyBytesParsed = 0;

  const lineStats = await readLinesBackward(filePath, (line) => {
    if (line.bytes && line.byteLength <= SKELETON_INLINE_MAX_BYTES) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line.bytes.toString("utf8")) as Record<string, unknown>;
      } catch {
        return "continue";
      }
      bodyBytesParsed += line.byteLength;
      const sessionHeader = headerFromParsed(parsed);
      if (sessionHeader) {
        header = sessionHeader;
        return "continue";
      }
      const sk = skeletonFromParsed(parsed, line.byteOffset, line.byteLength);
      if (sk) newestFirst.push(sk);
      return "continue";
    }
    if (!line.prefix) return "continue";
    const scan = scanTopLevelFields(line.prefix);
    if (scan.fields.type === "session") {
      header = header ?? headerFromScan(scan);
      return "continue";
    }
    if (longLineNeedsFallback(scan)) {
      fallback = true;
      return "continue";
    }
    const sk = skeletonFromScan(scan, line.byteOffset, line.byteLength);
    if (sk && sk !== "header") newestFirst.push(sk);
    return "continue";
  }, options);

  const headerRead = readHeaderPrefix(filePath, lineStats.fileSize, (size) => {
    if (size > lineStats.maxRetainedBytes) lineStats.maxRetainedBytes = size;
  });
  if (!header && headerRead.header) header = headerRead.header;

  const skeletons = newestFirst.reverse();
  return {
    skeletons,
    header,
    name: sessionNameFromSkeletons(skeletons),
    fallback,
    stats: {
      ...lineStats,
      bytesRead: lineStats.bytesRead + headerRead.bytesRead,
      bodyBytesParsed,
    },
  };
}

/** True when a tail suffix could stop. The production scanner does not use this. */
export function skeletonSuffixIsEnough(skeletons: readonly EntrySkeleton[]): boolean {
  if (skeletons.length === 0) return false;
  const byId = new Map(skeletons.map((sk) => [sk.id, sk]));
  const path: EntrySkeleton[] = [];
  const seen = new Set<string>();
  let cur: EntrySkeleton | undefined = skeletons[skeletons.length - 1];
  let reachedRoot = false;
  while (cur) {
    if (seen.has(cur.id)) break;
    seen.add(cur.id);
    path.push(cur);
    if (cur.parentId === null) {
      reachedRoot = true;
      break;
    }
    const parent = byId.get(cur.parentId);
    if (!parent) break;
    cur = parent;
  }

  let closed = reachedRoot;
  if (!closed) {
    const compaction = path.find((entry) => entry.type === "compaction" && entry.firstKeptEntryId);
    if (compaction?.firstKeptEntryId && byId.has(compaction.firstKeptEntryId)) closed = true;
  }
  if (!closed) return false;

  let thinkingKnown = reachedRoot;
  let modelKnown = reachedRoot;
  for (const entry of path) {
    if (!thinkingKnown && entry.type === "thinking_level_change") thinkingKnown = true;
    if (!modelKnown && entry.type === "model_change" && entry.provider && entry.modelId) modelKnown = true;
    if (!modelKnown && entry.role === "assistant" && entry.provider && entry.modelId) modelKnown = true;
    if (thinkingKnown && modelKnown) break;
  }
  return thinkingKnown && modelKnown;
}

export function skeletonsToSdkEntries(skeletons: readonly EntrySkeleton[]): SessionEntry[] {
  const entries: SessionEntry[] = [];
  for (const sk of skeletons) {
    if (sk.entry) {
      entries.push(sk.entry);
      continue;
    }
    const base = {
      id: sk.id,
      parentId: sk.parentId,
      timestamp: sk.timestamp,
    };
    if (sk.type === "message") {
      // Empty placeholder. `sk.preview` must not land in content: context
      // projection and compaction would treat it as the real body. Page text
      // is filled from disk (pread); preview is only for firstMessage / tree.
      const role = sk.role ?? "user";
      const content = role === "assistant" || role === "toolResult" ? [] : "";
      const message: Record<string, unknown> = { role, content };
      if (role === "assistant") {
        message.provider = sk.provider ?? "";
        message.model = sk.modelId ?? "";
      }
      entries.push({ ...base, type: "message", message } as unknown as SessionEntry);
      continue;
    }
    if (sk.type === "compaction") {
      const entry: Record<string, unknown> = {
        ...base,
        type: "compaction",
        summary: "",
        firstKeptEntryId: sk.firstKeptEntryId ?? "",
        tokensBefore: 0,
      };
      if (sk.hasSystemMessage) {
        entry.systemMessage = { role: "system", content: "", timestamp: 1 };
      }
      entries.push(entry as unknown as SessionEntry);
      continue;
    }
    if (sk.type === "branch_summary") {
      // Non-empty placeholder so sessionEntryToContextMessages counts the slot.
      // The real summary is filled when this entry is on the page (pread).
      entries.push({
        ...base,
        type: "branch_summary",
        summary: sk.deferredBody ? "." : "",
        fromId: sk.fromId ?? "",
      } as unknown as SessionEntry);
      continue;
    }
    if (sk.type === "thinking_level_change") {
      entries.push({ ...base, type: "thinking_level_change", thinkingLevel: sk.thinkingLevel ?? "off" } as unknown as SessionEntry);
      continue;
    }
    if (sk.type === "model_change") {
      entries.push({
        ...base,
        type: "model_change",
        provider: sk.provider ?? "",
        modelId: sk.modelId ?? "",
      } as unknown as SessionEntry);
      continue;
    }
    if (sk.type === "custom_message") {
      entries.push({
        ...base,
        type: "custom_message",
        customType: sk.customType ?? "",
        content: [],
        display: true,
      } as unknown as SessionEntry);
      continue;
    }
    if (sk.type === "session_info") {
      entries.push({ ...base, type: "session_info", name: sk.name ?? "" } as unknown as SessionEntry);
      continue;
    }
    entries.push({ ...base, type: sk.type } as unknown as SessionEntry);
  }
  return entries;
}

export function contextProducingIds(
  entries: readonly SessionEntry[],
  leafId?: string | null,
): string[] {
  return buildContextEntries(entries as SessionEntry[], leafId)
    .filter((entry) => sessionEntryToContextMessages(entry).length > 0)
    .map((entry) => entry.id);
}

export function contextSettingsFromEntries(
  entries: readonly SessionEntry[],
  leafId?: string | null,
): { thinkingLevel: string; model: { provider: string; modelId: string } | null } {
  if (leafId === null || entries.length === 0) return { thinkingLevel: "off", model: null };
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let leaf = leafId ? byId.get(leafId) : entries[entries.length - 1];
  if (!leaf) leaf = entries[entries.length - 1];
  const path: SessionEntry[] = [];
  const seen = new Set<string>();
  let cur: SessionEntry | undefined = leaf;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  path.reverse();
  let thinkingLevel = "off";
  let model: { provider: string; modelId: string } | null = null;
  for (const entry of path) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = (entry as { thinkingLevel?: string }).thinkingLevel ?? thinkingLevel;
    } else if (entry.type === "model_change") {
      const change = entry as { provider?: string; modelId?: string };
      if (change.provider && change.modelId) {
        model = { provider: change.provider, modelId: change.modelId };
      }
    } else if (entry.type === "message") {
      const message = (entry as { message?: { role?: string; provider?: string; model?: string } }).message;
      if (message?.role === "assistant" && message.provider && message.model) {
        model = { provider: message.provider, modelId: message.model };
      }
    }
  }
  return { thinkingLevel, model };
}

const COMPACTION_PREFIX = "*The conversation history before this point was compacted into the following summary:*\n\n";
const BRANCH_PREFIX = "*The conversation briefly explored another branch and returned with this summary:*\n\n";

/**
 * One entry may project to N messages (compaction + systemMessage). The last
 * projected message keeps the real entry id so Fork still targets it; earlier
 * ones get a stable `:extra:N` suffix so entryIds[i] stays aligned with messages[i].
 */
export function entryIdsForProjectedMessages(entryId: string, messageCount: number): string[] {
  if (messageCount <= 0) return [];
  if (messageCount === 1) return [entryId];
  const ids: string[] = [];
  for (let i = 0; i < messageCount - 1; i += 1) {
    ids.push(`${entryId}:extra:${i}`);
  }
  ids.push(entryId);
  return ids;
}

export function projectProducingMessages(
  entriesInContextOrder: readonly SessionEntry[],
  mapMessage?: (message: LooseMessage) => LooseMessage,
): { messages: LooseMessage[]; entryIds: string[] } {
  const messages: LooseMessage[] = [];
  const entryIds: string[] = [];
  const map = mapMessage ?? ((message: LooseMessage) => message);
  for (const entry of entriesInContextOrder) {
    const rawMessages = sessionEntryToContextMessages(entry) as LooseMessage[];
    if (rawMessages.length === 0) continue;
    const projected: LooseMessage[] = [];
    for (const raw of rawMessages) {
      if (raw.role === "compactionSummary") {
        projected.push({
          role: "user",
          content: `${COMPACTION_PREFIX}${raw.summary ?? ""}`,
          timestamp: raw.timestamp,
        });
        continue;
      }
      if (raw.role === "branchSummary") {
        projected.push({
          role: "custom",
          customType: "branch-summary",
          content: `${BRANCH_PREFIX}${raw.summary ?? ""}`,
          display: true,
          timestamp: raw.timestamp,
        });
        continue;
      }
      projected.push(map(raw));
    }
    entryIds.push(...entryIdsForProjectedMessages(entry.id, projected.length));
    messages.push(...projected);
  }
  return { messages, entryIds };
}

export function projectedRolesForAlignment(entriesInContextOrder: readonly SessionEntry[]): string[] {
  return projectProducingMessages(entriesInContextOrder).messages.map((message) => message.role ?? "");
}

export function sliceAlignedPage(
  roles: readonly string[],
  offset: number,
  limit: number,
): { start: number; end: number; hasMore: boolean } {
  if (!(limit > 0)) return { start: 0, end: roles.length, hasMore: false };
  const end = Math.max(0, roles.length - offset);
  if (!(end > 0)) return { start: 0, end: 0, hasMore: false };
  const rawStart = Math.max(0, end - limit);
  const minStart = Math.max(0, end - CONTEXT_PAGE_HARD_CAP, rawStart - ALIGN_MAX_EXTRA);
  let start = rawStart;
  if (roles[start] === "toolResult") {
    while (start > minStart && roles[start] === "toolResult") start -= 1;
  }
  if (roles[start] !== "user") {
    while (start > minStart && roles[start] !== "user") start -= 1;
  }
  return { start, end, hasMore: start > 0 };
}

export function shallowCopyEntries(entries: readonly SessionEntry[]): SessionEntry[] {
  return entries.map((entry) => {
    const copy = { ...entry } as SessionEntry;
    if (entry.type === "message") {
      const message = (entry as { message?: object }).message;
      if (message && typeof message === "object") {
        (copy as { message: object }).message = { ...message };
      }
    }
    return copy;
  });
}

function messageText(message: LooseMessage | undefined): string {
  if (!message) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
        const text = (block as { text?: unknown }).text;
        if (typeof text === "string") return text;
      }
    }
  }
  return "";
}

/** First 160 characters of a message, for sidebar / tree labels only. */
export function previewFromEntry(entry: SessionEntry | undefined): string | undefined {
  if (!entry || entry.type !== "message") return undefined;
  const message = (entry as { message?: { content?: unknown } }).message;
  if (!message) return undefined;
  let text = "";
  const content = message.content;
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === "string") {
        text += part;
      } else if (part && typeof part === "object") {
        const block = part as { type?: string; text?: unknown };
        if (block.type === "text" && typeof block.text === "string") text += block.text;
      }
      if (text.length >= SKELETON_PREVIEW_MAX) break;
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > SKELETON_PREVIEW_MAX ? text.slice(0, SKELETON_PREVIEW_MAX) : text;
}

function messageContentIsPlaceholder(content: unknown): boolean {
  return content === "" || (Array.isArray(content) && content.length === 0);
}

/**
 * Tree nodes need a short label. Fill that on a copy when the SDK entry is
 * still an empty deferred placeholder. The SDK entries themselves stay empty
 * so context projection never sees preview text.
 */
function treeEntriesFromSkeletons(
  skeletons: readonly EntrySkeleton[],
  sdkEntries: readonly SessionEntry[],
): SessionEntry[] {
  const previewById = new Map<string, string>();
  for (const sk of skeletons) {
    if (sk.preview) previewById.set(sk.id, sk.preview);
  }
  return shallowCopyEntries(sdkEntries).map((entry) => {
    const preview = previewById.get(entry.id);
    if (!preview || entry.type !== "message") return entry;
    const message = (entry as { message?: { role?: string; content?: unknown } }).message;
    if (!message || !messageContentIsPlaceholder(message.content)) return entry;
    const role = message.role;
    const content = role === "assistant" || role === "toolResult"
      ? [{ type: "text", text: preview }]
      : preview;
    return { ...entry, message: { ...message, content } } as SessionEntry;
  });
}

function cloneMessage(message: LooseMessage): LooseMessage {
  const copy: LooseMessage = { ...message };
  if (Array.isArray(message.content)) {
    copy.content = message.content.map((block) => (
      block && typeof block === "object" ? { ...(block as object) } : block
    ));
  }
  return copy;
}

function shadowedForLeaf(
  entries: readonly SessionEntry[],
  leafId: string | null,
): { entryId: string; shadowedCount: number } | null {
  if (leafId === null) return null;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const leaf = byId.get(leafId) ?? entries[entries.length - 1];
  if (!leaf) return null;
  const path: SessionEntry[] = [];
  const seen = new Set<string>();
  let cur: SessionEntry | undefined = leaf;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  path.reverse();
  let compactionId: string | undefined;
  let firstKeptEntryId: string | undefined;
  for (const entry of path) {
    if (entry.type === "compaction") {
      compactionId = entry.id;
      firstKeptEntryId = (entry as { firstKeptEntryId?: string }).firstKeptEntryId;
    }
  }
  if (!compactionId) return null;
  const compactionIdx = path.findIndex((entry) => entry.id === compactionId);
  const firstKeptIdx = firstKeptEntryId
    ? path.findIndex((entry, index) => index < compactionIdx && entry.id === firstKeptEntryId)
    : -1;
  const startIdx = firstKeptIdx >= 0 ? firstKeptIdx : compactionIdx;
  let shadowedCount = 0;
  for (let i = 0; i < startIdx; i += 1) {
    if (path[i].type === "message") shadowedCount += 1;
  }
  if (shadowedCount <= 0) return null;
  return { entryId: compactionId, shadowedCount };
}

type SkeletonCacheItem = {
  skeletons: EntrySkeleton[];
  header: SessionHeaderFields | null;
  name?: string;
  fileSize: number;
  filePath: string;
  retainedBytes: number;
};

/** Drop the parsed body. The current request keeps using the original skeleton. */
function stripSkeletonForCache(sk: EntrySkeleton): EntrySkeleton {
  const preview = sk.entry ? (previewFromEntry(sk.entry) ?? sk.preview) : sk.preview;
  const stripped: EntrySkeleton = {
    byteOffset: sk.byteOffset,
    byteLength: sk.byteLength,
    id: sk.id,
    parentId: sk.parentId,
    type: sk.type,
    timestamp: sk.timestamp,
    deferredBody: sk.entry ? true : sk.deferredBody,
  };
  if (sk.role) stripped.role = sk.role;
  if (sk.firstKeptEntryId) stripped.firstKeptEntryId = sk.firstKeptEntryId;
  if (sk.hasSystemMessage) stripped.hasSystemMessage = sk.hasSystemMessage;
  if (sk.provider) stripped.provider = sk.provider;
  if (sk.modelId) stripped.modelId = sk.modelId;
  if (sk.thinkingLevel) stripped.thinkingLevel = sk.thinkingLevel;
  if (sk.customType) stripped.customType = sk.customType;
  if (sk.name) stripped.name = sk.name;
  if (sk.fromId) stripped.fromId = sk.fromId;
  if (preview) stripped.preview = preview;
  stripped.retainedBytes = Buffer.byteLength(JSON.stringify(stripped));
  return stripped;
}

function tailCache(): Map<string, SkeletonCacheItem> {
  const g = globalThis as { __annovibeSessionTailSkeleton?: Map<string, SkeletonCacheItem> };
  if (!g.__annovibeSessionTailSkeleton) g.__annovibeSessionTailSkeleton = new Map();
  return g.__annovibeSessionTailSkeleton;
}

export function clearSessionTailCacheForTests(): void {
  const g = globalThis as { __annovibeSessionTailSkeleton?: Map<string, SkeletonCacheItem> };
  g.__annovibeSessionTailSkeleton = new Map();
}

export function retainedSkeletonBytes(): number {
  let total = 0;
  for (const item of tailCache().values()) total += item.retainedBytes;
  return total;
}

export function listSkeletonCacheForTests(): Array<{
  filePath: string;
  retainedBytes: number;
  skeletonCount: number;
  withEntry: number;
}> {
  return [...tailCache().values()].map((item) => ({
    filePath: item.filePath,
    retainedBytes: item.retainedBytes,
    skeletonCount: item.skeletons.length,
    withEntry: item.skeletons.reduce((count, sk) => count + (sk.entry ? 1 : 0), 0),
  }));
}

export function cachedSkeletonsForTests(filePath: string): EntrySkeleton[] {
  for (const item of tailCache().values()) {
    if (item.filePath === filePath) return item.skeletons;
  }
  return [];
}

function rememberSkeleton(
  filePath: string,
  key: string,
  item: { skeletons: EntrySkeleton[]; header: SessionHeaderFields | null; name?: string; fileSize: number },
): void {
  const skeletons = item.skeletons.map(stripSkeletonForCache);
  let retainedBytes = 0;
  for (const sk of skeletons) retainedBytes += sk.retainedBytes ?? 0;
  const cache = tailCache();
  // A newer mtime/size for this path replaces every older slot. The in-flight
  // `read.skeletons` array is not the one stored here.
  for (const existingKey of [...cache.keys()]) {
    if (cache.get(existingKey)?.filePath === filePath) cache.delete(existingKey);
  }
  cache.set(key, {
    skeletons,
    header: item.header,
    name: item.name,
    fileSize: item.fileSize,
    filePath,
    retainedBytes,
  });
  while (cache.size > MAX_SKELETON_FILES || retainedSkeletonBytes() > MAX_SKELETON_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function takeSkeleton(key: string): SkeletonCacheItem | null {
  const cache = tailCache();
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function readParsedLine(fd: number, sk: EntrySkeleton, note: (size: number) => void): { entry: SessionEntry; bytes: number } {
  const buf = Buffer.alloc(sk.byteLength);
  note(buf.length);
  const n = readSync(fd, buf, 0, sk.byteLength, sk.byteOffset);
  const entry = JSON.parse(buf.toString("utf8", 0, n)) as SessionEntry;
  return { entry, bytes: n };
}

export function resolveTailLeafId(
  requested: string | null | undefined,
  knownIds: readonly string[],
  fileTipId: string | null,
): string | null {
  const real = realEntryId(requested);
  if (!real) return fileTipId;
  return knownIds.includes(real) ? real : fileTipId;
}

export function shouldUseFullContextCache(
  cachedLeafId: string | null | undefined,
  requestedLeafId: string | null | undefined,
): boolean {
  const requested = realEntryId(requestedLeafId);
  if (!requested) return true;
  return cachedLeafId === requested;
}

export function selectFullReadLeaf(input: {
  fileLeafId: string | null;
  requestedLeafId: string | null | undefined;
  knownIds: readonly string[];
}): { leafId: string | null; writeContextCache: boolean } {
  const leafId = resolveTailLeafId(input.requestedLeafId, input.knownIds, input.fileLeafId);
  return { leafId, writeContextCache: leafId === input.fileLeafId };
}

function assembleSkeletonPage(
  skeletons: EntrySkeleton[],
  header: SessionHeaderFields | null,
  name: string | undefined,
  input: ResolveTailInput,
  source: "scan" | "skeleton-cache",
  fileSize: number,
  preadPage: boolean,
  scanStats?: SkeletonReadStats,
): ResolveTailResult {
  const sdkEntries = skeletonsToSdkEntries(skeletons);
  const fileTipId = skeletons.length > 0 ? skeletons[skeletons.length - 1].id : null;
  const leafId = resolveTailLeafId(
    input.leafId,
    skeletons.map((sk) => sk.id),
    fileTipId,
  );
  const settings = contextSettingsFromEntries(sdkEntries, leafId);
  const producingIds = contextProducingIds(sdkEntries, leafId);
  const byId = new Map(sdkEntries.map((entry) => [entry.id, entry]));
  const ordered = producingIds
    .map((id) => byId.get(id))
    .filter((entry): entry is SessionEntry => !!entry);
  const roles = projectedRolesForAlignment(ordered);
  const page = sliceAlignedPage(roles, input.offset, input.limit);

  const ranges: Array<{ id: string; msgStart: number; msgEnd: number }> = [];
  let cursor = 0;
  for (const entry of ordered) {
    const count = sessionEntryToContextMessages(entry).length;
    if (count === 0) continue;
    ranges.push({ id: entry.id, msgStart: cursor, msgEnd: cursor + count });
    cursor += count;
  }
  const pageRanges = ranges.filter((range) => range.msgEnd > page.start && range.msgStart < page.end);
  const skeletonById = new Map(skeletons.map((sk) => [sk.id, sk]));

  let extraBytes = 0;
  let extraParsed = 0;
  let extraRetained = 0;
  const note = (size: number) => {
    if (size > extraRetained) extraRetained = size;
  };
  const loaded = new Map<string, SessionEntry>();
  const needed = pageRanges
    .map((range) => skeletonById.get(range.id))
    .filter((sk): sk is EntrySkeleton => !!sk);

  if (preadPage) {
    const fd = openSync(input.filePath, "r");
    try {
      for (const sk of needed) {
        const read = readParsedLine(fd, sk, note);
        extraBytes += read.bytes;
        extraParsed += read.bytes;
        loaded.set(sk.id, read.entry);
      }
    } finally {
      closeSync(fd);
    }
  } else {
    for (const sk of needed) {
      if (sk.entry && !sk.deferredBody) {
        loaded.set(sk.id, sk.entry);
        continue;
      }
      const fd = openSync(input.filePath, "r");
      try {
        const read = readParsedLine(fd, sk, note);
        extraBytes += read.bytes;
        extraParsed += read.bytes;
        loaded.set(sk.id, read.entry);
      } finally {
        closeSync(fd);
      }
    }
  }

  const pageEntries = pageRanges.map((range) => loaded.get(range.id) ?? byId.get(range.id)!);
  const projected = projectProducingMessages(pageEntries, input.mapMessage);
  const skip = pageRanges.length > 0 ? page.start - pageRanges[0].msgStart : 0;
  const take = page.end - page.start;
  const messages = projected.messages.slice(skip, skip + take);
  // entryIds are 1:1 with projected messages (extras use `:extra:N`), so the
  // same message-index window applies. Never slice producingIds by message index.
  const entryIds = projected.entryIds.slice(skip, skip + take);

  let firstMessage = "";
  const firstUser = roles.findIndex((role) => role === "user");
  if (firstUser >= 0) {
    const range = ranges.find((item) => firstUser >= item.msgStart && firstUser < item.msgEnd);
    const sk = range ? skeletonById.get(range.id) : undefined;
    if (range && sk) {
      const entry = loaded.get(sk.id) ?? ((!sk.deferredBody && sk.entry) ? sk.entry : undefined);
      if (entry) {
        const projectedFirst = projectProducingMessages([entry]);
        firstMessage = messageText(projectedFirst.messages[firstUser - range.msgStart]);
      }
      // Loaded body, then the short cache preview, then a placeholder.
      // Do not parse a multi-MB first user row just for the sidebar.
      if (!firstMessage && sk.preview) firstMessage = sk.preview;
      if (!firstMessage) firstMessage = "(message)";
    }
  }

  // The summary often sits behind Load earlier. The expand button looks this
  // metadata up by entry id, so it has to travel with every page, not only the
  // page that happens to contain the compaction entry.
  const shadow = shadowedForLeaf(sdkEntries, leafId);
  const compactions = shadow ? [shadow] : undefined;
  const chunkBytes = input.chunkBytes ?? JSONL_CHUNK_BYTES;
  const stats: SkeletonReadStats = scanStats && !preadPage
    ? {
      ...scanStats,
      bytesRead: scanStats.bytesRead + extraBytes,
      bodyBytesParsed: scanStats.bodyBytesParsed + extraParsed,
      maxRetainedBytes: Math.max(scanStats.maxRetainedBytes, extraRetained),
    }
    : {
      bytesRead: extraBytes,
      bodyBytesParsed: extraParsed,
      fileSize,
      reachedStart: true,
      maxRetainedBytes: extraRetained,
      chunkBytes,
      // 这一次调用没有扫文件（骨架缓存命中 / 只 pread 了需要的行）。
      yields: 0,
    };

  return {
    messages,
    entryIds,
    totalMessages: roles.length,
    hasMore: page.hasMore,
    thinkingLevel: settings.thinkingLevel,
    model: settings.model,
    compactions,
    skeletons,
    treeEntries: treeEntriesFromSkeletons(skeletons, sdkEntries),
    name,
    header,
    firstMessage,
    leafId,
    stats,
    cacheWrite: "none",
    source,
  };
}

function sliceFullCache(input: ResolveTailInput): ResolveTailResult {
  const cached = input.cachedFull!;
  const roles = cached.messages.map((message) => message.role ?? "");
  const page = sliceAlignedPage(roles, input.offset, input.limit);
  const map = input.mapMessage ?? ((message: LooseMessage) => message);
  const messages = cached.messages
    .slice(page.start, page.end)
    .map((message) => map(cloneMessage(message)));
  const entryIds = cached.entryIds.slice(page.start, page.end);
  const compactions = cached.compactions && cached.compactions.length > 0
    ? cached.compactions
    : undefined;
  const first = cached.messages.find((message) => message.role === "user");
  return {
    messages,
    entryIds,
    totalMessages: cached.messages.length,
    hasMore: page.hasMore,
    thinkingLevel: cached.thinkingLevel,
    model: cached.model,
    compactions,
    skeletons: [],
    treeEntries: [],
    header: null,
    firstMessage: messageText(first),
    leafId: null,
    stats: {
      bytesRead: 0,
      bodyBytesParsed: 0,
      fileSize: 0,
      reachedStart: true,
      maxRetainedBytes: 0,
      chunkBytes: input.chunkBytes ?? JSONL_CHUNK_BYTES,
      yields: 0,
    },
    cacheWrite: "none",
    source: "full-cache",
  };
}

function fallbackResult(read: SkeletonRead): ResolveTailResult {
  return {
    messages: [],
    entryIds: [],
    totalMessages: 0,
    hasMore: false,
    thinkingLevel: "off",
    model: null,
    skeletons: [],
    treeEntries: [],
    header: read.header,
    firstMessage: "",
    leafId: null,
    stats: read.stats,
    cacheWrite: "none",
    source: "fallback",
  };
}

export async function resolveSessionTailPage(input: ResolveTailInput): Promise<ResolveTailResult> {
  if (input.cachedFull && shouldUseFullContextCache(input.cachedLeafId, input.leafId)) {
    return sliceFullCache(input);
  }
  const st = statSync(input.filePath);
  const key = `${input.filePath}\0${st.mtimeMs}\0${st.size}`;
  const hit = takeSkeleton(key);
  if (hit) {
    return assembleSkeletonPage(hit.skeletons, hit.header, hit.name, input, "skeleton-cache", hit.fileSize, true);
  }
  const read = await readSessionSkeleton(input.filePath, {
    chunkBytes: input.chunkBytes,
    yieldAfterMs: input.yieldAfterMs,
  });
  if (read.fallback) return fallbackResult(read);
  rememberSkeleton(input.filePath, key, {
    skeletons: read.skeletons,
    header: read.header,
    name: read.name,
    fileSize: read.stats.fileSize,
  });
  return assembleSkeletonPage(
    read.skeletons,
    read.header,
    read.name,
    input,
    "scan",
    read.stats.fileSize,
    false,
    read.stats,
  );
}

export function tailReadWithinBudget(
  stats: { bytesRead: number; bodyBytesParsed: number; maxRetainedBytes: number },
  fileSize: number,
  hugeBytes: number,
  chunkBytes?: number,
): boolean {
  const chunk = chunkBytes ?? JSONL_CHUNK_BYTES;
  // The scan reads to the file head, so bytesRead may equal fileSize. A second
  // copy of the huge line would push it past one extra chunk.
  return stats.bodyBytesParsed < hugeBytes
    && stats.maxRetainedBytes <= chunk + SKELETON_PREFIX_BYTES
    && stats.bytesRead <= fileSize + chunk;
}
