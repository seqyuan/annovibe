/**
 * POST /api/im/turn — Process an IM turn with SSE streaming.
 * Called by the im-gateway process.
 */
import { NextRequest, NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { readProjectImConfig, isUserAllowed, pairUserIfCodeMatches, pairingInstructions } from "@/lib/im/config";
import { resolveImSessionForProject } from "@/lib/im/session";
import { runImTurn, IM_TURN_TIMEOUT_MS, type ImTurnEvent } from "@/lib/im/turn";
import { injectImChannelPrompt } from "@/lib/im/system-prompt";
import { verifyGatewayToken } from "@/lib/im/gateway-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 600; // 10 minutes

interface TurnRequest {
  cwd: string;
  userId: string;
  message: string;
  chatId?: string | null;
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
    return NextResponse.json({ error: "Missing cwd, userId, or message" }, { status: 400 });
  }

  const config = readProjectImConfig(cwd);
  if (!config?.enabled) {
    return NextResponse.json({ error: "IM not enabled for this project" }, { status: 400 });
  }

  // Check pairing
  const pairingAttempt = pairUserIfCodeMatches(config, cwd, userId, message);
  if (pairingAttempt.paired) {
    return NextResponse.json({ ok: true, reply: pairingAttempt.reply, paired: true });
  }

  if (!isUserAllowed(pairingAttempt.config, userId)) {
    return NextResponse.json({ ok: true, reply: pairingInstructions(pairingAttempt.config, cwd) });
  }

  // Resolve or create session
  const { sessionId } = await resolveImSessionForProject(cwd);
  const session = getRpcSession(sessionId);
  if (!session?.isAlive()) {
    return NextResponse.json({ error: "Failed to start session" }, { status: 500 });
  }

  if (session.isBusy()) {
    return NextResponse.json({ error: "Project bot is busy" }, { status: 409 });
  }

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
          reply: error instanceof Error ? error.message : String(error),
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
