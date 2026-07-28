"use client";

export type RunningSessionListener = (runningSessionIds: string[]) => void;

declare global {
  interface Window {
    __annovibeRunningSessionSubscribe?: (listener: RunningSessionListener) => () => void;
  }
}

const listeners = new Set<RunningSessionListener>();
let latestIds: string[] | null = null;
let worker: SharedWorker | null = null;
let pollingTimer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let testUnsubscribe: (() => void) | null = null;
let transportStarted = false;
let lifecycleListenersInstalled = false;

function publish(ids: string[]): void {
  latestIds = [...new Set(ids.filter((id): id is string => typeof id === "string"))];
  for (const listener of listeners) {
    try { listener(latestIds); } catch { /* isolate subscriber failures */ }
  }
}

async function pollOnce(): Promise<void> {
  try {
    const response = await fetch("/api/agent/running", { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json() as { runningSessionIds?: string[] };
    if (Array.isArray(body.runningSessionIds)) publish(body.runningSessionIds);
  } catch {
    // A later poll or foreground reconciliation will recover.
  }
}

function startPolling(): void {
  if (pollingTimer || listeners.size === 0) return;
  void pollOnce();
  pollingTimer = setInterval(() => { void pollOnce(); }, 5_000);
}

function stopPolling(): void {
  if (!pollingTimer) return;
  clearInterval(pollingTimer);
  pollingTimer = null;
}

function startTransport(): void {
  if (transportStarted || typeof window === "undefined") return;
  transportStarted = true;

  if (window.__annovibeRunningSessionSubscribe) {
    testUnsubscribe = window.__annovibeRunningSessionSubscribe(publish);
    return;
  }

  if (typeof SharedWorker === "undefined") {
    startPolling();
    return;
  }

  try {
    worker = new SharedWorker("/running-session-worker.js?v=1", {
      name: "annovibe-running-sessions-v1",
      type: "classic",
    });
    worker.port.onmessage = (message: MessageEvent<unknown>) => {
      const data = message.data as { type?: string; runningSessionIds?: unknown };
      if (data.type === "transport") {
        startPolling();
        return;
      }
      if (data.type !== "running" || !Array.isArray(data.runningSessionIds)) return;
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
      stopPolling();
      publish(data.runningSessionIds.filter((id): id is string => typeof id === "string"));
    };
    worker.onerror = () => startPolling();
    worker.port.start();
    worker.port.postMessage({ type: "subscribe" });
    startupTimer = setTimeout(() => startPolling(), 3_000);
  } catch {
    worker = null;
    startPolling();
  }
}

function stopTransport(): void {
  if (!transportStarted) return;
  transportStarted = false;
  if (startupTimer) clearTimeout(startupTimer);
  startupTimer = null;
  stopPolling();
  testUnsubscribe?.();
  testUnsubscribe = null;
  if (worker) {
    try { worker.port.postMessage({ type: "disconnect" }); } catch { /* worker already gone */ }
    try { worker.port.close(); } catch { /* port already closed */ }
  }
  worker = null;
  latestIds = null;
}

function installLifecycleListeners(): void {
  if (lifecycleListenersInstalled || typeof window === "undefined") return;
  lifecycleListenersInstalled = true;
  window.addEventListener("pagehide", stopTransport);
  window.addEventListener("pageshow", handlePageShow);
}

function removeLifecycleListeners(): void {
  if (!lifecycleListenersInstalled || typeof window === "undefined") return;
  lifecycleListenersInstalled = false;
  window.removeEventListener("pagehide", stopTransport);
  window.removeEventListener("pageshow", handlePageShow);
}

function handlePageShow(): void {
  if (listeners.size > 0) startTransport();
}

export function subscribeRunningSessionIds(listener: RunningSessionListener): () => void {
  listeners.add(listener);
  if (latestIds) listener(latestIds);
  installLifecycleListeners();
  startTransport();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTransport();
      removeLifecycleListeners();
    }
  };
}
