import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { randomUUID } from "crypto";
import { dirname, join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type SessionKind = "workbench" | "chat";
export type SessionCreatedBy = "launcher" | "fork" | "manual";

export interface SessionGoalState {
  id: string;
  objective: string;
  status: "active" | "paused" | "budget-limited" | "complete" | "dropped";
  tokenBudget?: number;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface SessionMeta {
  sessionKind: SessionKind;
  lastToolNames: string[];
  createdBy: SessionCreatedBy;
  createdAt: string;
  initialSourcePath?: string;
  initialKernel?: "r" | "python";
  initialKernelId?: string;
  initialKernelDisplayName?: string;
  goal?: SessionGoalState;
}

const META_PATH = join(getAgentDir(), "annovibe-session-meta.json");
let writeLock: Promise<void> = Promise.resolve();

function ensureMetaDir(): void {
  const dir = dirname(META_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function atomicWrite(data: Record<string, SessionMeta>): void {
  ensureMetaDir();
  const tmpPath = `${META_PATH}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  renameSync(tmpPath, META_PATH);
}

async function withWriteLock<T>(fn: () => T | Promise<T>): Promise<T> {
  const previous = writeLock;
  let release!: () => void;
  writeLock = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

function normalizeMeta(value: unknown): SessionMeta | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const sessionKind = record.sessionKind === "workbench" || record.sessionKind === "chat" ? record.sessionKind : null;
  if (!sessionKind) return null;
  const createdBy = record.createdBy === "launcher" || record.createdBy === "fork" || record.createdBy === "manual" ? record.createdBy : "manual";
  const lastToolNames = Array.isArray(record.lastToolNames) ? record.lastToolNames.filter((name): name is string => typeof name === "string") : [];
  const createdAt = typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString();
  const initialSourcePath = typeof record.initialSourcePath === "string" && record.initialSourcePath ? record.initialSourcePath : undefined;
  const initialKernel = record.initialKernel === "r" || record.initialKernel === "python" ? record.initialKernel : undefined;
  const initialKernelId = typeof record.initialKernelId === "string" && record.initialKernelId ? record.initialKernelId : undefined;
  const initialKernelDisplayName = typeof record.initialKernelDisplayName === "string" && record.initialKernelDisplayName ? record.initialKernelDisplayName : undefined;
  let goal: SessionGoalState | undefined;
  if (record.goal && typeof record.goal === "object") {
    const g = record.goal as Record<string, unknown>;
    if (typeof g.id === "string" && typeof g.objective === "string" && typeof g.status === "string") {
      goal = {
        id: g.id,
        objective: g.objective,
        status: g.status as SessionGoalState["status"],
        tokenBudget: typeof g.tokenBudget === "number" ? g.tokenBudget : undefined,
        tokensUsed: typeof g.tokensUsed === "number" ? g.tokensUsed : 0,
        timeUsedSeconds: typeof g.timeUsedSeconds === "number" ? g.timeUsedSeconds : 0,
        createdAt: typeof g.createdAt === "number" ? g.createdAt : Date.now(),
        updatedAt: typeof g.updatedAt === "number" ? g.updatedAt : Date.now(),
      };
    }
  }
  return { sessionKind, lastToolNames, createdBy, createdAt, initialSourcePath, initialKernel, initialKernelId, initialKernelDisplayName, goal };
}

export function loadAllSessionMeta(): Record<string, SessionMeta> {
  if (!existsSync(META_PATH)) return {};
  try {
    const raw = JSON.parse(readFileSync(META_PATH, "utf-8")) as Record<string, unknown>;
    const normalized: Record<string, SessionMeta> = {};
    for (const [sessionId, value] of Object.entries(raw)) {
      const meta = normalizeMeta(value);
      if (meta) normalized[sessionId] = meta;
    }
    return normalized;
  } catch {
    return {};
  }
}

export function getSessionMeta(sessionId: string): SessionMeta | null {
  return loadAllSessionMeta()[sessionId] ?? null;
}

export async function setSessionMeta(sessionId: string, meta: SessionMeta): Promise<void> {
  await withWriteLock(() => {
    const data = loadAllSessionMeta();
    data[sessionId] = meta;
    atomicWrite(data);
  });
}

export async function updateSessionMeta(sessionId: string, patch: Partial<SessionMeta>): Promise<void> {
  await withWriteLock(() => {
    const data = loadAllSessionMeta();
    const existing = data[sessionId];
    if (!existing) return;
    data[sessionId] = { ...existing, ...patch };
    atomicWrite(data);
  });
}

export async function removeSessionMeta(sessionId: string): Promise<void> {
  await withWriteLock(() => {
    const data = loadAllSessionMeta();
    if (!(sessionId in data)) return;
    delete data[sessionId];
    atomicWrite(data);
  });
}

export async function setSessionGoal(sessionId: string, goal: SessionGoalState | undefined): Promise<void> {
  await withWriteLock(() => {
    const data = loadAllSessionMeta();
    const existing = data[sessionId];
    if (!existing) {
      if (!goal) return;
      data[sessionId] = { sessionKind: "chat", lastToolNames: [], createdBy: "manual", createdAt: new Date().toISOString(), goal };
    } else {
      data[sessionId] = { ...existing, goal };
    }
    atomicWrite(data);
  });
}
