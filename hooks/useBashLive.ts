"use client";

/**
 * Live shell output for `!cmd` / `!!cmd` runs.
 *
 * Extracted from useAgentSession: it owns its own buffer + 60 ms flush timer,
 * so it can be reasoned about (and torn down) without the streaming machinery.
 * The parent keeps agent-running/phase bookkeeping through `onRunningChange`.
 */

import { appendCapped } from "@/lib/bash-live-buffer";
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

  /**
   * Callers usually pass inline callbacks. Keeping them in a ref means the
   * returned functions stay identity-stable: if `begin`/`finish` changed on
   * every render, any effect that lists them as a dependency would re-run
   * forever (that produced an infinite get_tools/get_commands loop when a
   * session was selected from the sidebar).
   */
  const callbacksRef = useRef({ onRunningChange, onDone });
  callbacksRef.current = { onRunningChange, onDone };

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
    callbacksRef.current.onRunningChange?.(true, command);
  }, [clearTimer]);

  /** Stop the run and drop the live panel. */
  const finish = useCallback(() => {
    clearTimer();
    bufferRef.current = "";
    runningRef.current = false;
    setRunning(false);
    setLive(null);
    callbacksRef.current.onRunningChange?.(false);
  }, [clearTimer]);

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
      callbacksRef.current.onRunningChange?.(true, command);
      return true;
    }

    if (event.type === "bash_execution_update") {
      const chunk = typeof event.chunk === "string" ? event.chunk : "";
      if (!chunk) return true;
      // Cap the pending buffer too: `!yes` can deliver gigabytes between flushes.
      bufferRef.current = appendCapped(bufferRef.current, chunk).text;
      if (!timerRef.current) {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          const buffered = bufferRef.current;
          bufferRef.current = "";
          if (!buffered) return;
          setLive((prev) => (prev ? { ...prev, output: appendCapped(prev.output, buffered).text } : prev));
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
      callbacksRef.current.onRunningChange?.(false);
      callbacksRef.current.onDone?.();
      return true;
    }

    return false;
  }, [clearTimer, flushMs]);

  return { live, running, isRunning, begin, finish, handleEvent };
}
