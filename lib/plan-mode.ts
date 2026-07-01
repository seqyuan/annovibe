import type { SessionEntry } from "./types";

export interface PlanModeTodo {
  step: number;
  text: string;
  completed: boolean;
}

export interface PlanModeSnapshot {
  enabled: boolean;
  todos: PlanModeTodo[];
  executing: boolean;
}

export const EMPTY_PLAN_MODE_SNAPSHOT: PlanModeSnapshot = {
  enabled: false,
  todos: [],
  executing: false,
};

function normalizeTodo(raw: unknown, index: number): PlanModeTodo | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const text = typeof record.text === "string"
    ? record.text.replace(/\s+/g, " ").trim()
    : typeof record.step === "string"
      ? record.step.replace(/\s+/g, " ").trim()
      : "";
  if (!text) return null;
  const step = typeof record.step === "number" && Number.isFinite(record.step)
    ? record.step
    : index + 1;
  return {
    step,
    text,
    completed: record.completed === true || record.status === "completed",
  };
}

export function normalizePlanModeSnapshot(raw: unknown): PlanModeSnapshot {
  if (!raw || typeof raw !== "object") return EMPTY_PLAN_MODE_SNAPSHOT;
  const record = raw as Record<string, unknown>;
  const todos = Array.isArray(record.todos)
    ? record.todos.map(normalizeTodo).filter((todo): todo is PlanModeTodo => todo !== null)
    : [];
  return {
    enabled: record.enabled === true,
    todos,
    executing: record.executing === true,
  };
}

export function getLatestPlanModeSnapshot(entries: SessionEntry[]): PlanModeSnapshot {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.type === "custom" && entry.customType === "plan-mode") {
      return normalizePlanModeSnapshot(entry.data);
    }
  }
  return EMPTY_PLAN_MODE_SNAPSHOT;
}

export function planModeSnapshotsEqual(a: PlanModeSnapshot, b: PlanModeSnapshot): boolean {
  if (a.enabled !== b.enabled || a.executing !== b.executing || a.todos.length !== b.todos.length) return false;
  return a.todos.every((todo, index) => {
    const other = b.todos[index];
    return other.step === todo.step && other.text === todo.text && other.completed === todo.completed;
  });
}
