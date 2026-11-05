/**
 * SSE Reader — fetch + ReadableStream-based SSE consumption.
 *
 * Replaces browser EventSource with manual ReadableStream reader that:
 *   - Reads bytes chunk-by-chunk via fetch().body.getReader()
 *   - Parses SSE lines manually (no hidden buffering)
 *   - Supports abort via AbortController
 *   - Supports reconnection with exponential backoff
 *   - Tracks connection state explicitly
 *
 * Adapted from annodex's sse-reader pattern.
 */

export type SSEReaderConnectionState = "idle" | "connecting" | "connected" | "closed" | "error";

export interface SSEReaderOptions {
  url: string;
  onEvent: (data: string, eventId?: string) => void;
  onStateChange?: (state: SSEReaderConnectionState) => void;
  onFatalError?: (error: Error) => void;
  /**
   * A *handler* threw while applying a well-formed frame. Kept separate from
   * transport noise: the parser used to swallow both, so a bug in the event
   * handler silently dropped events (a lost `message_end` or `bash_done` looked
   * like "the UI randomly forgot the last message").
   */
  onHandlerError?: (error: unknown, data: string) => void;
  maxReconnectAttempts?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  autoReconnect?: boolean;
}

export interface SSEReaderHandle {
  state: SSEReaderConnectionState;
  connect: () => void;
  close: () => void;
  abortController: AbortController;
}

// ============================================================================
// consumeSSEStream — core parsing loop
// ============================================================================

export async function consumeSSEStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onEvent: (data: string, eventId?: string) => void,
  signal?: AbortSignal,
  onHandlerError?: (error: unknown, data: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEventId: string | undefined;

  const processLine = (line: string) => {
    if (line.startsWith("id: ")) {
      currentEventId = line.slice(4);
      return;
    }
    if (!line.startsWith("data: ")) return;
    const dataStr = line.slice(6);
    if (dataStr === "[DONE]") return;
    try {
      onEvent(dataStr, currentEventId);
    } catch (error) {
      // Report, then keep reading: one bad frame must not kill the stream. The
      // reporter is what turns a silent handler bug into something visible.
      if (onHandlerError) onHandlerError(error, dataStr);
      else console.error("[annovibe] SSE handler threw", error);
    } finally {
      currentEventId = undefined;
    }
  };

  const aborted = new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    signal?.addEventListener("abort", () => resolve(), { once: true });
  });

  while (true) {
    const readResult = await Promise.race([
      reader.read(),
      aborted.then(() => ({ done: true as const, value: undefined as unknown as Uint8Array })),
    ]);

    if (readResult.done) break;

    buffer += decoder.decode(readResult.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) processLine(line);
  }

  // Flush remaining buffer
  if (buffer.trim()) {
    const lines = buffer.split("\n");
    for (const line of lines) processLine(line);
  }
}

// ============================================================================
// createSSEReader — managed fetch+reader lifecycle with exponential backoff
// ============================================================================

export function createSSEReader(options: SSEReaderOptions): SSEReaderHandle {
  const {
    url,
    onEvent,
    onStateChange,
    onFatalError,
    onHandlerError,
    maxReconnectAttempts = Infinity,
    reconnectBaseMs = 1000,
    reconnectMaxMs = 30_000,
    autoReconnect = true,
  } = options;

  let _state: SSEReaderConnectionState = "idle";
  let abortController = new AbortController();
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEventId: string | null = null;
  let closed = false;

  const handleEvent = (data: string, eventId?: string) => {
    if (eventId) lastEventId = eventId;
    onEvent(data, eventId);
  };

  const setState = (state: SSEReaderConnectionState) => {
    if (_state === state) return;
    _state = state;
    onStateChange?.(state);
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed) return;
    if (!autoReconnect) {
      setState("error");
      return;
    }
    if (reconnectAttempt >= maxReconnectAttempts) {
      setState("error");
      onFatalError?.(new Error(`Max reconnect attempts (${maxReconnectAttempts}) reached`));
      return;
    }

    // Exponential backoff: 1s → 2s → 4s → … → 30s cap
    const delay = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
    setState("connecting");

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      doConnect();
    }, delay);
  };

  const doConnect = async () => {
    if (closed) return;
    clearReconnectTimer();

    abortController = new AbortController();
    setState("connecting");

    try {
      const response = await fetch(url, {
        signal: abortController.signal,
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
          ...(lastEventId ? { "Last-Event-ID": lastEventId } : {}),
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const body = response.body;
      if (!body) {
        throw new Error("Response has no readable body");
      }

      const reader = body.getReader();
      setState("connected");
      reconnectAttempt = 0; // Reset on successful connection

      await consumeSSEStream(reader, handleEvent, abortController.signal, onHandlerError);

      // Explicitly cancel on close so mocked streams and non-standard fetch
      // implementations release their underlying connection immediately.
      if (abortController.signal.aborted) {
        try { await reader.cancel(); } catch { /* stream already closed */ }
      }
      reader.releaseLock();
      setState("closed");

      if (!closed && autoReconnect) {
        scheduleReconnect();
      }
    } catch (error: unknown) {
      if (closed) {
        setState("closed");
        return;
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        setState("closed");
        return;
      }

      setState("error");
      if (autoReconnect) {
        scheduleReconnect();
      }
    }
  };

  const connect = () => {
    closed = false;
    reconnectAttempt = 0;
    clearReconnectTimer();
    doConnect();
  };

  const close = () => {
    closed = true;
    clearReconnectTimer();
    abortController.abort();
    setState("closed");
  };

  return {
    get state() {
      return _state;
    },
    connect,
    close,
    get abortController() {
      return abortController;
    },
  };
}
