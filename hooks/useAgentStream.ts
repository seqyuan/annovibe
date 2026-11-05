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

/**
 * A handler threw while applying a frame. This must be visible: the previous
 * behaviour was an empty `catch`, so a dropped `message_end` / `bash_done` cost
 * the tail of a reply with zero signal anywhere.
 *
 * Throttled per session — a handler bug repeats on every frame, and a 200-event
 * replay would otherwise print 200 identical stack traces.
 */
const handlerErrorReportedAt = new Map<string, number>();
const HANDLER_ERROR_THROTTLE_MS = 30_000;

function reportStreamHandlerError(
  sid: string,
  event: { type: string },
  error: unknown,
  raw?: string,
): void {
  const now = Date.now();
  const last = handlerErrorReportedAt.get(sid) ?? 0;
  setStreamConnectionState(sid, "error");
  if (now - last < HANDLER_ERROR_THROTTLE_MS) return;
  handlerErrorReportedAt.set(sid, now);
  console.error(`[annovibe] SSE handler failed for "${event.type}" (session ${sid})`, {
    error,
    ...(raw ? { frame: raw.slice(0, 200) } : {}),
  });
}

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
          // Parse and *apply* are separate failure modes: a malformed frame is
          // transport noise (ignore it), while a throwing handler is our bug and
          // used to be swallowed identically — a dropped `message_end` or
          // `bash_done` then looked like "the UI forgot the last message".
          let event: AgentStreamEvent;
          try {
            event = JSON.parse(dataStr) as AgentStreamEvent;
          } catch {
            return; // malformed frame
          }
          if (event.type === "connected") settle();
          if (sessionIdRef.current !== sid) return;
          try {
            callbacksRef.current.onEvent(event);
          } catch (error) {
            reportStreamHandlerError(sid, event, error);
          }
        },
        onHandlerError: (error, dataStr) => {
          reportStreamHandlerError(sid, { type: "unparsed" }, error, dataStr);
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
