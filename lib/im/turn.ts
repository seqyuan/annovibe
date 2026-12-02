/**
 * IM turn logic — wraps AgentSessionWrapper into an async generator
 * that yields streaming events for WeCom live reply.
 */
import type { AgentSessionWrapper } from "../rpc-manager.ts";

export type ImTurnPhase = "waiting_model" | "streaming" | "running_tools";

export type ImTurnEvent =
  | { type: "status"; phase: ImTurnPhase }
  | { type: "delta"; text: string }
  | { type: "done"; ok: boolean; reply: string; sessionId?: string; paired?: boolean };

export const IM_TURN_TIMEOUT_MS = 10 * 60 * 1000;

class AsyncQueue<T> {
  private readonly buffered: T[] = [];
  private readonly waiters: Array<(value: T) => void> = [];
  private closed = false;

  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) { waiter(value); return; }
    this.buffered.push(value);
  }

  async shift(): Promise<T> {
    if (this.buffered.length > 0) return this.buffered.shift()!;
    if (this.closed) throw new Error("queue closed");
    return new Promise<T>((resolve) => { this.waiters.push(resolve); });
  }

  close(): void { this.closed = true; }
}

/**
 * Run an IM turn as an async generator.
 * Subscribes to AgentSessionWrapper events, queues them, and yields
 * ImTurnEvents for the caller to push to WeCom via StreamingReplyHandle.
 */
export async function* runImTurn(
  session: AgentSessionWrapper,
  message: string,
): AsyncGenerator<ImTurnEvent, void, void> {
  let accumulatedText = "";
  let activeTools = 0;
  let phase: ImTurnPhase = "waiting_model";
  let finished = false;
  const cleanup: {
    timeout?: ReturnType<typeof setTimeout>;
    unsubscribe?: () => void;
  } = {};
  const queue = new AsyncQueue<ImTurnEvent>();

  const finish = (event: ImTurnEvent): void => {
    if (finished) return;
    finished = true;
    if (cleanup.timeout) clearTimeout(cleanup.timeout);
    cleanup.unsubscribe?.();
    queue.push(event);
    queue.close();
  };

  cleanup.unsubscribe = session.onEvent((event) => {
    if (finished) return;

    switch (event.type) {
      case "agent_start":
        phase = "waiting_model";
        queue.push({ type: "status", phase: "waiting_model" });
        break;

      case "message_update": {
        const msg = event.message as { role?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
        if (msg?.role !== "assistant") break;
        const content = msg.content;
        if (!Array.isArray(content)) break;
        const textBlocks = content
          .filter((b): b is { type: "text"; text: string } => b?.type === "text" && typeof b.text === "string")
          .map((b) => b.text);
        if (textBlocks.length === 0) break;
        accumulatedText = textBlocks.join("\n\n");
        if (phase !== "running_tools") phase = "streaming";
        queue.push({ type: "delta", text: accumulatedText });
        break;
      }

      case "tool_execution_start":
        activeTools += 1;
        phase = "running_tools";
        queue.push({ type: "status", phase: "running_tools" });
        break;

      case "tool_execution_end":
        activeTools = Math.max(0, activeTools - 1);
        if (activeTools === 0) {
          phase = accumulatedText ? "streaming" : "waiting_model";
          queue.push({ type: "status", phase });
        }
        break;

      case "agent_end": {
        if (event.willRetry === true) {
          accumulatedText = "";
          activeTools = 0;
          phase = "waiting_model";
          queue.push({ type: "status", phase });
          break;
        }
        const error = (event as { error?: string }).error;
        if (error) {
          finish({ type: "done", ok: false, reply: error, sessionId: session.sessionId });
        } else if (accumulatedText.trim()) {
          finish({ type: "done", ok: true, reply: accumulatedText.trim(), sessionId: session.sessionId });
        } else {
          finish({ type: "done", ok: false, reply: "Agent finished without a text reply.", sessionId: session.sessionId });
        }
        break;
      }

      default:
        break;
    }
  });

  cleanup.timeout = setTimeout(() => {
    finish({ type: "done", ok: false, reply: "IM turn timed out.", sessionId: session.sessionId });
  }, IM_TURN_TIMEOUT_MS);

  yield { type: "status", phase: "waiting_model" };

  try {
    await session.send({ type: "prompt", message });
  } catch (error) {
    finish({ type: "done", ok: false, reply: error instanceof Error ? error.message : String(error), sessionId: session.sessionId });
  }

  while (true) {
    let event: ImTurnEvent;
    try {
      event = await queue.shift();
    } catch {
      break;
    }
    yield event;
    if (event.type === "done") break;
  }
}
