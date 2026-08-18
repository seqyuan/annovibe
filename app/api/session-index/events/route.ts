import { subscribeIndexChanges, ensureIndexWatch, makeInvalidationId } from "@/lib/session-index-watch";

export const dynamic = "force-dynamic";

/**
 * SSE stream of index-invalidated hints. A hint only tells the client "this
 * scope may have changed" — the client must re-probe and install a stable
 * revision from a full list response. Revisions are never pushed here.
 */
export async function GET() {
  ensureIndexWatch();
  const encoder = new TextEncoder();
  let cleanupFn: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (data: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(data));
        } catch {
          closed = true;
        }
      };

      const unsubscribe = subscribeIndexChanges((event) => {
        send(`data: ${JSON.stringify(event)}\n\n`);
      });

      // Initial invalidate events for this connection only — never broadcast and
      // never bump a generation (a new tab must not wake every other tab).
      send(`data: ${JSON.stringify({ type: "index-invalidated", scope: "projects", invalidationId: makeInvalidationId() })}\n\n`);
      send(`data: ${JSON.stringify({ type: "index-invalidated", scope: "all-cwds", invalidationId: makeInvalidationId() })}\n\n`);

      const heartbeat = setInterval(() => {
        send(`: ping\n\n`);
      }, 30_000);

      cleanupFn = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(heartbeat);
      };

      try {
        const signal = (controller as unknown as { signal?: AbortSignal }).signal;
        signal?.addEventListener("abort", cleanupFn);
      } catch {
        // signal may be unavailable in some runtimes — cancel() still cleans up
      }
    },
    cancel() {
      cleanupFn?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-cache",
      Connection: "keep-alive",
    },
  });
}
