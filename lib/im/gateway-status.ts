import type { ImGatewayState } from "./config.ts";

export type ImGatewayStatusTone = "running" | "stopped" | "stale";

export interface ImGatewayStatus {
  tone: ImGatewayStatusTone;
  label: string;
  startedAt: string | null;
  pid: number | null;
  alive: boolean;
}

export function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function evaluateImGatewayStatus(state: ImGatewayState | null | undefined): ImGatewayStatus {
  const startedAt = typeof state?.startedAt === "string" && state.startedAt.trim()
    ? state.startedAt.trim()
    : null;
  const pid = typeof state?.pid === "number" && Number.isFinite(state.pid) ? state.pid : null;
  const alive = isProcessAlive(pid);

  if (alive) {
    return {
      tone: "running",
      label: "Gateway running",
      startedAt,
      pid,
      alive: true,
    };
  }

  if (startedAt || pid) {
    return {
      tone: "stale",
      label: "Gateway stopped",
      startedAt,
      pid,
      alive: false,
    };
  }

  return {
    tone: "stopped",
    label: "Gateway not started",
    startedAt: null,
    pid: null,
    alive: false,
  };
}

export function formatGatewayStartedAt(startedAt: string | null): string | null {
  if (!startedAt) return null;
  const date = new Date(startedAt);
  if (Number.isNaN(date.getTime())) return startedAt;
  return date.toLocaleString();
}
