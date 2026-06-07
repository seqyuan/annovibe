import { createHash, randomUUID } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { getAgentDir, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import {
  getCanonicalProjectContextPath,
  getCanonicalProjectMemoryPath,
  getProjectContextPath,
  getProjectMemoryPath,
} from "./context-files";

export type MemoryVeracity = "unknown" | "tool" | "user";
export type MemoryType = "fact" | "context" | "preference" | "decision" | "note";

export interface MemoryRecord {
  id: string;
  content: string;
  timestamp: string;
  importance: number;
  veracity: MemoryVeracity;
  memoryType: MemoryType;
  source: string;
  sessionId: string;
  cwd: string;
  metadata: Record<string, string | number | boolean | null>;
  governance: {
    tier: "working";
    candidate: "none" | "spark" | "project_memory";
    reason: string | null;
    promotedTo?: Array<"memory" | "context">;
    promotedAt?: Partial<Record<"memory" | "context", string>>;
  };
}

export interface RecallResult extends MemoryRecord {
  score: number;
  matchedTerms: string[];
}

export interface MemoryStatusItem {
  id: string;
  content: string;
  timestamp: string;
  importance: number;
  memoryType: MemoryType;
  candidate: "none" | "spark" | "project_memory";
  promotedTo: Array<"memory" | "context">;
}

export interface MemoryStatusSummary {
  filePath: string;
  count: number;
  candidateCount: number;
  byType: Record<MemoryType, number>;
  recent: MemoryStatusItem[];
  topCandidates: MemoryStatusItem[];
}

interface RetainInput {
  content: string;
  importance?: number;
  source?: string;
  sessionId: string;
  cwd: string;
  veracity?: MemoryVeracity;
  memoryType?: MemoryType;
  metadata?: Record<string, string | number | boolean | null>;
}

interface ReflectResult {
  answer: string;
  results: RecallResult[];
}

export interface PromotionResult {
  memoryId: string;
  target: "memory" | "context";
  filePath: string;
  created: boolean;
  promotedAt: string;
}

const MEMORY_DIR = "memory";
const MEMORY_FILE = "entries.jsonl";
const DEFAULT_IMPORTANCE = 0.75;

function clampImportance(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_IMPORTANCE;
  return Math.max(0, Math.min(1, Number(value.toFixed(3))));
}

function encodeProjectKey(cwd: string): string {
  return createHash("sha1").update(cwd).digest("hex");
}

function getProjectMemoryDir(cwd: string): string {
  return join(getAgentDir(), MEMORY_DIR, encodeProjectKey(cwd));
}

function getProjectMemoryFile(cwd: string): string {
  return join(getProjectMemoryDir(cwd), MEMORY_FILE);
}

function ensureParentDir(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9_\-.:\u4e00-\u9fff]+/i)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function normalizeRecord(raw: unknown): MemoryRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Partial<MemoryRecord>;
  if (typeof record.id !== "string" || typeof record.content !== "string" || typeof record.timestamp !== "string") {
    return null;
  }
  return {
    id: record.id,
    content: record.content,
    timestamp: record.timestamp,
    importance: clampImportance(record.importance),
    veracity: record.veracity === "tool" || record.veracity === "user" ? record.veracity : "unknown",
    memoryType: record.memoryType === "context" || record.memoryType === "preference" || record.memoryType === "decision" || record.memoryType === "note"
      ? record.memoryType
      : "fact",
    source: typeof record.source === "string" ? record.source : "annovibe",
    sessionId: typeof record.sessionId === "string" ? record.sessionId : "",
    cwd: typeof record.cwd === "string" ? record.cwd : "",
    metadata: record.metadata && typeof record.metadata === "object" ? record.metadata : {},
    governance: record.governance && typeof record.governance === "object"
      ? {
          tier: "working",
          candidate: (record.governance as { candidate?: unknown }).candidate === "spark" || (record.governance as { candidate?: unknown }).candidate === "project_memory"
            ? (record.governance as { candidate: "spark" | "project_memory" }).candidate
            : "none",
          reason: typeof (record.governance as { reason?: unknown }).reason === "string" ? (record.governance as { reason: string }).reason : null,
          promotedTo: Array.isArray((record.governance as { promotedTo?: unknown }).promotedTo)
            ? (record.governance as { promotedTo: unknown[] }).promotedTo.filter(
                (value): value is "memory" | "context" => value === "memory" || value === "context",
              )
            : [],
          promotedAt: typeof (record.governance as { promotedAt?: unknown }).promotedAt === "object" && (record.governance as { promotedAt?: unknown }).promotedAt !== null
            ? Object.fromEntries(
                Object.entries((record.governance as { promotedAt: Record<string, unknown> }).promotedAt)
                  .filter(([key, value]) => (key === "memory" || key === "context") && typeof value === "string"),
              ) as Partial<Record<"memory" | "context", string>>
            : {},
        }
      : { tier: "working", candidate: "none", reason: null, promotedTo: [], promotedAt: {} },
  };
}

function readRecords(cwd: string): MemoryRecord[] {
  const filePath = getProjectMemoryFile(cwd);
  if (!existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const parsed: MemoryRecord[] = [];
    for (const line of lines) {
      const record = normalizeRecord(JSON.parse(line));
      if (record) parsed.push(record);
    }
    return parsed;
  } catch {
    return [];
  }
}

async function appendRecord(cwd: string, record: MemoryRecord): Promise<void> {
  const filePath = getProjectMemoryFile(cwd);
  ensureParentDir(filePath);
  await withFileMutationQueue(filePath, async () => {
    const existing = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
    const payload = `${existing}${existing.endsWith("\n") || existing.length === 0 ? "" : "\n"}${JSON.stringify(record)}\n`;
    writeFileSync(filePath, payload, "utf8");
  });
}

async function replaceRecords(cwd: string, nextRecords: MemoryRecord[]): Promise<void> {
  const filePath = getProjectMemoryFile(cwd);
  ensureParentDir(filePath);
  await withFileMutationQueue(filePath, async () => {
    const payload = nextRecords.length > 0
      ? `${nextRecords.map((record) => JSON.stringify(record)).join("\n")}\n`
      : "";
    writeFileSync(filePath, payload, "utf8");
  });
}

function lexicalScore(queryTerms: string[], haystack: string): { score: number; matchedTerms: string[] } {
  const lower = haystack.toLowerCase();
  const matchedTerms = unique(queryTerms.filter((term) => lower.includes(term)));
  if (queryTerms.length === 0) {
    return { score: 0, matchedTerms };
  }
  const coverage = matchedTerms.length / queryTerms.length;
  const phraseBonus = lower.includes(queryTerms.join(" ")) ? 0.15 : 0;
  return { score: coverage + phraseBonus, matchedTerms };
}

function recencyScore(timestamp: string): number {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return 0.2;
  const ageDays = Math.max(0, (Date.now() - time) / (1000 * 60 * 60 * 24));
  return Math.exp(-ageDays / 30);
}

function compareRecall(a: RecallResult, b: RecallResult): number {
  if (b.score !== a.score) return b.score - a.score;
  if (b.importance !== a.importance) return b.importance - a.importance;
  return Date.parse(b.timestamp) - Date.parse(a.timestamp);
}

export async function retainMemory(input: RetainInput): Promise<MemoryRecord> {
  const importance = clampImportance(input.importance);
  const candidate = importance >= 0.9
    ? "project_memory"
    : importance >= 0.7 || input.memoryType === "decision" || input.memoryType === "context"
      ? "spark"
      : "none";
  const record: MemoryRecord = {
    id: randomUUID(),
    content: input.content.trim(),
    timestamp: new Date().toISOString(),
    importance,
    veracity: input.veracity ?? "tool",
    memoryType: input.memoryType ?? "fact",
    source: input.source ?? "annovibe.retain",
    sessionId: input.sessionId,
    cwd: input.cwd,
    metadata: input.metadata ?? {},
    governance: {
      tier: "working",
      candidate,
      reason: candidate === "project_memory"
        ? "high importance durable record"
        : candidate === "spark"
          ? "candidate for promoted insight"
          : null,
      promotedTo: [],
      promotedAt: {},
    },
  };
  await appendRecord(input.cwd, record);
  return record;
}

function findRecordOrThrow(records: MemoryRecord[], memoryId: string): MemoryRecord {
  const record = records.find((item) => item.id === memoryId);
  if (!record) {
    throw new Error(`Memory ${memoryId} not found`);
  }
  return record;
}

function normalizeMarkdownBlock(content: string): string {
  return content.replace(/\r\n/g, "\n").trim();
}

function ensureFileWithHeader(filePath: string, header: string): { content: string; created: boolean } {
  ensureParentDir(filePath);
  if (!existsSync(filePath)) {
    const initial = `${header}\n\n`;
    writeFileSync(filePath, initial, "utf8");
    return { content: initial, created: true };
  }
  return { content: readFileSync(filePath, "utf8"), created: false };
}

async function appendMarkdownEntry(filePath: string, header: string, entry: string): Promise<{ created: boolean }> {
  const normalizedEntry = normalizeMarkdownBlock(entry);
  let created = false;
  await withFileMutationQueue(filePath, async () => {
    const ensured = ensureFileWithHeader(filePath, header);
    created = ensured.created;
    if (ensured.content.includes(normalizedEntry)) {
      return;
    }
    const suffix = ensured.content.trimEnd().length > 0 ? "\n\n" : "";
    writeFileSync(filePath, `${ensured.content.trimEnd()}${suffix}${normalizedEntry}\n`, "utf8");
  });
  return { created };
}

function appendProjectMemoryEntry(filePath: string, record: MemoryRecord): Promise<{ created: boolean }> {
  const lines = [
    `## ${record.timestamp.slice(0, 10)} — ${record.memoryType}`,
    "",
    record.content.trim(),
    "",
    `- Memory ID: \`${record.id}\``,
    `- Importance: ${record.importance.toFixed(2)}`,
    `- Source: ${record.source}`,
  ];
  const sessionId = record.sessionId.trim();
  if (sessionId) {
    lines.push(`- Session: \`${sessionId}\``);
  }
  return appendMarkdownEntry(filePath, "# Project Memory", lines.join("\n"));
}

function appendProjectContextEntry(filePath: string, record: MemoryRecord): Promise<{ created: boolean }> {
  const lines = [
    `- ${record.content.trim()}`,
    `  - Memory ID: \`${record.id}\``,
    `  - Type: ${record.memoryType}`,
    `  - Importance: ${record.importance.toFixed(2)}`,
    `  - Captured: ${record.timestamp}`,
  ];
  return appendMarkdownEntry(filePath, "# Project Context", lines.join("\n"));
}

async function markPromoted(cwd: string, memoryId: string, target: "memory" | "context", promotedAt: string): Promise<void> {
  const records = readRecords(cwd);
  const nextRecords = records.map((record) => {
    if (record.id !== memoryId) return record;
    const promotedTo = record.governance.promotedTo ?? [];
    const nextPromotedTo = promotedTo.includes(target) ? promotedTo : [...promotedTo, target];
    return {
      ...record,
      governance: {
        ...record.governance,
        promotedTo: nextPromotedTo,
        promotedAt: {
          ...(record.governance.promotedAt ?? {}),
          [target]: promotedAt,
        },
      },
    };
  });
  await replaceRecords(cwd, nextRecords);
}

export async function promoteMemoryRecord(cwd: string, memoryId: string, target: "memory" | "context"): Promise<PromotionResult> {
  const records = readRecords(cwd);
  const record = findRecordOrThrow(records, memoryId);
  const filePath = target === "memory" ? getProjectMemoryPath(cwd) : getProjectContextPath(cwd);
  const canonicalPath = target === "memory" ? getCanonicalProjectMemoryPath(cwd) : getCanonicalProjectContextPath(cwd);
  const existingPath = existsSync(filePath) ? filePath : canonicalPath;

  const { created } = target === "memory"
    ? await appendProjectMemoryEntry(existingPath, record)
    : await appendProjectContextEntry(existingPath, record);

  const promotedAt = new Date().toISOString();
  await markPromoted(cwd, memoryId, target, promotedAt);

  return {
    memoryId,
    target,
    filePath: existingPath,
    created,
    promotedAt,
  };
}

export function recallMemories(cwd: string, query: string, limit = 5): RecallResult[] {
  const records = readRecords(cwd);
  const queryTerms = unique(tokenize(query));
  const queryText = query.trim().toLowerCase();
  const results = records
    .map((record) => {
      const combined = [
        record.content,
        JSON.stringify(record.metadata ?? {}),
        record.memoryType,
        record.source,
      ].join("\n");
      const lexical = lexicalScore(queryTerms, combined);
      const exactBonus = queryText && record.content.toLowerCase().includes(queryText) ? 0.35 : 0;
      const score = lexical.score * 0.65 + record.importance * 0.2 + recencyScore(record.timestamp) * 0.15 + exactBonus;
      return {
        ...record,
        score: Number(score.toFixed(4)),
        matchedTerms: lexical.matchedTerms,
      };
    })
    .filter((record) => record.score > 0);
  return results.sort(compareRecall).slice(0, Math.max(1, Math.min(20, limit)));
}

function formatMetadata(metadata: Record<string, string | number | boolean | null>): string | null {
  const entries = Object.entries(metadata).filter(([, value]) => value !== null && value !== "");
  if (entries.length === 0) return null;
  return entries.map(([key, value]) => `${key}=${String(value)}`).join(", ");
}

export function formatRecallResults(results: RecallResult[]): string {
  return results.map((result, index) => {
    const parts = [
      `${index + 1}. [${result.id}] importance=${result.importance.toFixed(2)} score=${result.score.toFixed(2)} ${result.timestamp}`,
      result.content,
    ];
    const meta = formatMetadata(result.metadata);
    if (meta) parts.push(`metadata: ${meta}`);
    if (result.matchedTerms.length > 0) parts.push(`matched: ${result.matchedTerms.join(", ")}`);
    return parts.join("\n");
  }).join("\n\n");
}

export function reflectMemories(cwd: string, query: string, context?: string, limit = 5): ReflectResult {
  const searchQuery = context?.trim() ? `${query}\n${context.trim()}` : query;
  const results = recallMemories(cwd, searchQuery, limit);
  if (results.length === 0) {
    return {
      answer: "No relevant information found to reflect on.",
      results,
    };
  }

  const top = results.slice(0, Math.min(3, results.length));
  const answerLines = [
    `Question: ${query.trim()}`,
    "",
    "Relevant memory signals:",
    ...top.map((item, index) => `- ${index + 1}. ${item.content}`),
  ];
  if (context?.trim()) {
    answerLines.push("", "Additional context:", context.trim());
  }
  answerLines.push(
    "",
    "Working synthesis:",
    top.length === 1
      ? top[0].content
      : top.map((item, index) => `${index + 1}) ${item.content}`).join("\n"),
  );
  return {
    answer: answerLines.join("\n"),
    results,
  };
}

export function getMemoryStoreInfo(cwd: string): { filePath: string; count: number } {
  const filePath = getProjectMemoryFile(cwd);
  return { filePath, count: readRecords(cwd).length };
}

export function getMemoryStatus(cwd: string): MemoryStatusSummary {
  const records = readRecords(cwd);
  const byType: Record<MemoryType, number> = {
    fact: 0,
    context: 0,
    preference: 0,
    decision: 0,
    note: 0,
  };
  for (const record of records) {
    byType[record.memoryType] += 1;
  }

  const sorted = [...records].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const toItem = (record: MemoryRecord): MemoryStatusItem => ({
    id: record.id,
    content: record.content,
    timestamp: record.timestamp,
    importance: record.importance,
    memoryType: record.memoryType,
    candidate: record.governance.candidate,
    promotedTo: record.governance.promotedTo ?? [],
  });
  const candidateRecords = sorted
    .filter((record) => record.governance.candidate !== "none" && (record.governance.promotedTo?.length ?? 0) < 2)
    .sort((a, b) => {
      if (b.importance !== a.importance) return b.importance - a.importance;
      return Date.parse(b.timestamp) - Date.parse(a.timestamp);
    });

  return {
    filePath: getProjectMemoryFile(cwd),
    count: records.length,
    candidateCount: candidateRecords.length,
    byType,
    recent: sorted.slice(0, 5).map(toItem),
    topCandidates: candidateRecords.slice(0, 5).map(toItem),
  };
}
