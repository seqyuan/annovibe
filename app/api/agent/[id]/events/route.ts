import { resolveSessionPath } from "@/lib/session-reader";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { statSync } from "fs";
import { apiErrorResponse } from "@/lib/api-error";
import { resolveApiErrorMessage } from "@/lib/api-error-message";

export const dynamic = "force-dynamic";

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// GET /api/agent/[id]/events - SSE stream of agent events
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const replayRequested = new URL(req.url).searchParams.get("replay") === "1";
  const lastEventIdHeader = req.headers.get("last-event-id");
  const afterEventId = lastEventIdHeader?.trim() || undefined;
  const replay = replayRequested || afterEventId !== undefined;

  // Fast path: already-running session
  let session = getRpcSession(id);
  if (!session || !session.isAlive()) {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return new Response("Session not found", { status: 404 });
    }
    // TOCTOU guard: the resolved path may have vanished since resolution and
    // reopening it would create a session file under a guessed cwd.
    try {
      statSync(filePath);
    } catch {
      return new Response("Session not found", { status: 404 });
    }
    const cwd = SessionManager.open(filePath).getHeader()?.cwd;
    if (!cwd) {
      return new Response("Session file is missing a cwd", { status: 404 });
    }
    if (!directoryExists(cwd)) {
      return new Response(`Project directory no longer exists: ${cwd}`, { status: 400 });
    }
    try {
      ({ session } = await startRpcSession(id, filePath, cwd));
    } catch (error) {
      return apiErrorResponse(error, { context: "GET /api/agent/[id]/events" });
    }
  }

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        try { controller.close(); } catch { /* already closed */ }
      };

      const encode = (data: unknown, eventId?: string) => {
        if (closed) return;
        const idLine = eventId !== undefined ? `id: ${eventId}\n` : "";
        const text = `${idLine}data: ${JSON.stringify(data)}\n\n`;
        try {
          controller.enqueue(new TextEncoder().encode(text));
        } catch {
          cleanup();
        }
      };

      try {
        unsubscribe = session.onEvent((event) => {
          const eventId = typeof event.__eventId === "string" ? event.__eventId : undefined;
          encode(event, eventId);
          // The wrapper was destroyed under us (idle timeout / project trust change /
          // delete). Its listener list is gone, so this stream can never receive
          // another event: end it so the client reconnects and gets a fresh wrapper.
          if (event.type === "session_detached") cleanup();
        }, { replay, afterEventId });

        // Send connected after listener registration
        encode({ type: "connected", sessionId: id });

        // If session has no active turn and the client requested replay (explicitly
        // or with Last-Event-ID), immediately send agent_end so the client doesn't
        // wait for events that will never arrive.
        // Do NOT send this on first connection — the client may be about to
        // send a prompt via a separate API call and needs the SSE to stay open.
        if (replay && !session.isBusy()) {
          encode({ type: "agent_end" });
        }

        // Heartbeat every 15s as a proper data event (not SSE comment).
        // EventSource.onmessage does NOT fire for comments starting with ':',
        // so the client idle watchdog never saw the old heartbeat and couldn't
        // distinguish between a live-but-quiet connection and a dead one.
        heartbeat = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(new TextEncoder().encode(
              `data: ${JSON.stringify({ type: "heartbeat" })}\n\n`,
            ));
          } catch {
            cleanup();
          }
        }, 15_000);

        req.signal?.addEventListener("abort", cleanup);
      } catch (error) {
        console.error("[api] GET /api/agent/[id]/events failed after the stream started:", error);
        const { error: message } = resolveApiErrorMessage(error, { status: 500 });
        encode({ type: "error", error: message });
        cleanup();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
