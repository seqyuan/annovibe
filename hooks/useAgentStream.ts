"use client";

/**
 * SSE lifecycle for one agent session.
 *
 * Extracted from useAgentSession: it owns the reader handle, the connect
 * promise (resolved on the server's `connected` event), the replay flag and
 * the reconnect bookkeeping. Callers supply the event sink and the reconnect
 * hook through refs, so the returned functions stay identity-stable.
 */

import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { createSSEReader, type SSEReaderHandle } from "@/lib/sse-reader";
import {
  ensureStreamActive,
  markStreamReconnect,
  setStreamConnectionState,
} from "@/lib/stream-session-manager";

export interface AgentStreamEvent {
  type: string;
  [key: string]: unknown;
}

export interface ConnectOptions {
  replay?: boolean;
  requireConnected?: boolean;
  timeoutMs?: number;
}

export interface UseAgentStreamOptions {
  /** Current session id; events from another session are dropped. */
  sessionIdRef: RefObject<string | null>;
  /** Called for every event of the current session. */
  onEvent: (event: AgentStreamEvent) => void;
  /** Called when an already-connected stream reconnects (state may have drifted). */
  onReconnect?: (sessionId: string) => void;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export function useAgentStream({
  sessionIdRef,
  onEvent,
  onReconnect,
  reconnectBaseMs = 1000,
  reconnectMaxMs = 30_000,
}: UseAgentStreamOptions) {
  const readerRef = useRef<SSEReaderHandle | null>(null);
  const callbacksRef = useRef({ onEvent, onReconnect });
  callbacksRef.current = { onEvent, onReconnect };

  const disconnect = useCallback(() => {
    readerRef.current?.close();
    readerRef.current = null;
  }, []);

  /** True when a reader exists and is neither closed nor errored. */
  const isActive = useCallback(() => {
    const reader = readerRef.current;
    return !!reader && reader.state !== "closed" && reader.state !== "error";
  }, []);

  const connect = useCallback((sid: string, options: ConnectOptions = {}): Promise<void> => {
    readerRef.current?.close();
    readerRef.current = null;

    const url = `/api/agent/${encodeURIComponent(sid)}/events${options.replay ? "?replay=1" : ""}`;
    ensureStreamActive(sid);

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let hasConnected = false;
      let reader: SSEReaderHandle | null = null;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) {
          reader?.close();
          if (readerRef.current === reader) readerRef.current = null;
          reject(error);
          return;
        }
        resolve();
      };
      const timeout = setTimeout(() => {
        if (options.requireConnected) settle(new Error("Timed out waiting for event stream connection"));
        else settle();
      }, options.timeoutMs ?? 30_000);

      reader = createSSEReader({
        url,
        onEvent: (dataStr) => {
          try {
            const event = JSON.parse(dataStr) as AgentStreamEvent;
            if (event.type === "connected") settle();
            if (sessionIdRef.current !== sid) return;
            callbacksRef.current.onEvent(event);
          } catch {
            // ignore malformed frames
          }
        },
        onStateChange: (state) => {
          setStreamConnectionState(sid, state);
          if (state === "connected") {
            if (hasConnected) {
              markStreamReconnect(sid);
              callbacksRef.current.onReconnect?.(sid);
            }
            hasConnected = true;
          }
        },
        reconnectBaseMs,
        reconnectMaxMs,
      });

      readerRef.current = reader;
      reader.connect();
    });
  }, [reconnectBaseMs, reconnectMaxMs, sessionIdRef]);

  // Close the stream when the component unmounts.
  useEffect(() => disconnect, [disconnect]);

  return { connect, disconnect, isActive, readerRef };
}
