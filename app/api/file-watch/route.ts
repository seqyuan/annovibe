import { NextRequest, NextResponse } from "next/server";
import { subscribe, type TreeUpdatePayload } from "@/lib/file-watch";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cwd = request.nextUrl.searchParams.get("cwd");
  if (!cwd) {
    return NextResponse.json({ error: "Missing cwd parameter" }, { status: 400 });
  }

  const allowedRoots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  let closed = false;

  const stream = new ReadableStream({
    start(controller) {
      const unsubscribe = subscribe(cwd, (payload: TreeUpdatePayload) => {
        if (closed) return;

        // Ignore empty updates
        if (payload.updatedDirs.length === 0 && payload.events.length === 0) return;

        try {
          controller.enqueue(
            new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`),
          );
        } catch {
          // Client disconnected
          closed = true;
          unsubscribe();
        }
      });

      // Send initial ping so the client knows the connection is live
      try {
        controller.enqueue(
          new TextEncoder().encode(`event: connected\ndata: ${JSON.stringify({ cwd })}\n\n`),
        );
      } catch {
        closed = true;
        unsubscribe();
      }

      // Clean up on abort (client disconnect)
      request.signal.addEventListener("abort", () => {
        if (closed) return;
        closed = true;
        unsubscribe();
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
