"use client";

/**
 * Live shell output for `!cmd` / `!!cmd` runs.
 *
 * Extracted from useAgentSession: it owns its own buffer + 60 ms flush timer,
 * so it can be reasoned about (and torn down) without the streaming machinery.
 * The parent keeps agent-running/phase bookkeeping through `onRunningChange`.
 */

import { useCallback, useEffect, useRef, useState } from "react";

export interface BashLiveState {
  command: string;
  output: string;
}

export interface BashRuntimeEvent {
  type: string;
  [key: string]: unknown;
}

export interface UseBashLiveOptions {
  /** Called when a shell run starts or stops (or is restored from get_state). */
  onRunningChange?: (running: boolean, command?: string) => void;
  /** Called after `bash_done`, so the caller can reload the session. */
  onDone?: () => void;
  /** Throttle for streamed chunks. */
  flushMs?: number;
}

const DEFAULT_FLUSH_MS = 60;

export function useBashLive({ onRunningChange, onDone, flushMs = DEFAULT_FLUSH_MS }: UseBashLiveOptions = {}) {
  const [live, setLive] = useState<BashLiveState | null>(null);
  const [running, setRunning] = useState(false);

  const runningRef = useRef(false);
  const bufferRef = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  /** Start (or restore) a run without touching the network. */
  const begin = useCallback((command: string) => {
    clearTimer();
    bufferRef.current = "";
    runningRef.current = true;
    setRunning(true);
    setLive({ command, output: "" });
    onRunningChange?.(true, command);
  }, [clearTimer, onRunningChange]);

  /** Stop the run and drop the live panel. */
  const finish = useCallback(() => {
    clearTimer();
    bufferRef.current = "";
    runningRef.current = false;
    setRunning(false);
    setLive(null);
    onRunningChange?.(false);
  }, [clearTimer, onRunningChange]);

  const isRunning = useCallback(() => runningRef.current, []);

  /** Returns true when the event belonged to the bash stream. */
  const handleEvent = useCallback((event: BashRuntimeEvent): boolean => {
    if (event.type === "bash_execution_start") {
      const command = String(event.command ?? "");
      clearTimer();
      bufferRef.current = "";
      runningRef.current = true;
      setRunning(true);
      setLive({ command, output: "" });
      onRunningChange?.(true, command);
      return true;
    }

    if (event.type === "bash_execution_update") {
      const chunk = typeof event.chunk === "string" ? event.chunk : "";
      if (!chunk) return true;
      bufferRef.current += chunk;
      if (!timerRef.current) {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          const buffered = bufferRef.current;
          bufferRef.current = "";
          if (!buffered) return;
          setLive((prev) => (prev ? { ...prev, output: prev.output + buffered } : prev));
        }, flushMs);
      }
      return true;
    }

    if (event.type === "bash_done") {
      clearTimer();
      bufferRef.current = "";
      runningRef.current = false;
      setRunning(false);
      setLive(null);
      onRunningChange?.(false);
      onDone?.();
      return true;
    }

    return false;
  }, [clearTimer, flushMs, onDone, onRunningChange]);

  return { live, running, isRunning, begin, finish, handleEvent };
}
