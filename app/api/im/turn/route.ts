/**
 * POST /api/im/turn — Process an IM turn with SSE streaming.
 * Called by the im-gateway process.
 */
import { NextRequest, NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { readProjectImConfig, isUserAllowed, pairUserIfCodeMatches, pairingInstructions } from "@/lib/im/config";
import { applyProjectImModel, resolveImSessionForProject } from "@/lib/im/session";
import { runImTurn, type ImTurnEvent } from "@/lib/im/turn";
import { verifyGatewayToken } from "@/lib/im/gateway-auth";
import { errorDetail } from "@/lib/api-error-message";

export const dynamic = "force-dynamic";
export const maxDuration = 600; // 10 minutes

interface TurnRequest {
  cwd: string;
  userId: string;
  message: string;
  chatId?: string | null;
}

function createDoneStream(event: Extract<ImTurnEvent, { type: "done" }>): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      controller.close();
    },
  }), {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function POST(request: NextRequest) {
  if (!verifyGatewayToken(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: TurnRequest;
  try {
    body = await request.json() as TurnRequest;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const cwd = (body.cwd ?? "").trim();
  const userId = (body.userId ?? "").trim();
  const message = (body.message ?? "").trim();

  if (!cwd || !userId || !message) {
    return createDoneStream({ type: "done", ok: false, reply: "Missing cwd, userId, or message" });
  }

  const config = readProjectImConfig(cwd);
  if (!config?.enabled) {
    return createDoneStream({ type: "done", ok: false, reply: "IM not enabled for this project" });
  }

  // Check pairing
  const pairingAttempt = pairUserIfCodeMatches(config, cwd, userId, message);
  if (pairingAttempt.paired) {
    return createDoneStream({ type: "done", ok: true, reply: pairingAttempt.reply ?? "已授权。你现在可以与此 bot 交互了。", paired: true });
  }

  if (!isUserAllowed(pairingAttempt.config, userId)) {
    return createDoneStream({ type: "done", ok: true, reply: pairingInstructions(pairingAttempt.config, cwd) });
  }

  // Resolve or create session
  const { sessionId } = await resolveImSessionForProject(cwd);
  const session = getRpcSession(sessionId);
  if (!session?.isAlive()) {
    return createDoneStream({ type: "done", ok: false, reply: "Failed to start session", sessionId });
  }

  if (session.isBusy()) {
    return createDoneStream({ type: "done", ok: false, reply: "Project bot is busy", sessionId });
  }

  await applyProjectImModel(cwd, session).catch(() => undefined);

  // Stream response
  const encoder = new TextEncoder();
  let cleanedUp = false;

  const stream = new ReadableStream({
    async start(controller) {
      const sendSSE = (event: ImTurnEvent) => {
        if (cleanedUp) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          cleanedUp = true;
        }
      };

      try {
        for await (const event of runImTurn(session, message)) {
          sendSSE(event);
          if (event.type === "done") break;
        }
      } catch (error) {
        sendSSE({
          type: "done",
          ok: false,
          reply: errorDetail(error),
          sessionId,
        });
      } finally {
        if (!cleanedUp) {
          try { controller.close(); } catch { /* ignore */ }
          cleanedUp = true;
        }
      }
    },
    cancel() { cleanedUp = true; },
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
