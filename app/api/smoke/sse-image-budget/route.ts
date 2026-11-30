import { NextResponse } from "next/server";
import { AgentSessionWrapper } from "@/lib/rpc-manager";
import type { AgentSessionLike, ModelRuntimeLike } from "@/lib/pi-types";

export const dynamic = "force-dynamic";

/**
 * Wire-level probe for the SSE image budget.
 *
 * `lib/agent-event-wire.test.mjs` proves `projectClientEvent()` strips an
 * over-budget tool-result image. It cannot prove the wrapper actually routes
 * `message_end` through it — that call site is in `forwardEvent()`, and a
 * "simplification" that forwards the raw event would leave every unit test
 * green while every listener (and the 200-event replay ring) keeps the base64.
 */
const PROBE_TIMEOUT_MS = 5_000;
const BIG = "A".repeat(400 * 1024);

export async function GET() {
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let emit: ((event: unknown) => void) | null = null;
  const entries: Array<{ type: string; id: string; message: unknown }> = [];
  const fakeSession = {
    sessionId: "sse-image-budget-smoke",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    subscribe: (listener: (event: unknown) => void) => {
      emit = listener;
      return () => { emit = null; };
    },
    sessionManager: { getEntries: () => entries },
    dispose: () => undefined,
  } as unknown as AgentSessionLike;
  const fakeRuntime = {} as ModelRuntimeLike;

  const wrapper = new AgentSessionWrapper(fakeSession, fakeRuntime);
  const received: Array<Record<string, unknown>> = [];
  const unsubscribe = wrapper.onEvent((event) => received.push(event as Record<string, unknown>));

  const scenario = async () => {
    wrapper.start();
    if (!emit) throw new Error("start() did not subscribe to the inner session");

    const push = async (message: Record<string, unknown>, entryId: string) => {
      entries.push({ type: "message", id: entryId, message });
      emit!({ type: "message_end", message });
      // `message_end` is forwarded one microtask later so the entry id exists.
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    const bigMessage = {
      role: "toolResult",
      toolCallId: "call-big",
      content: [
        { type: "text", text: "before" },
        { type: "image", mimeType: "image/png", data: BIG },
        { type: "text", text: "after" },
      ],
    };
    await push(bigMessage, "entry-big");

    const smallMessage = {
      role: "toolResult",
      toolCallId: "call-small",
      content: [{ type: "image", mimeType: "image/png", data: "A".repeat(1024) }],
    };
    await push(smallMessage, "entry-small");

    const bigFrame = received.find((event) => event.__entryId === "entry-big");
    const smallFrame = received.find((event) => event.__entryId === "entry-small");
    if (!bigFrame || !smallFrame) throw new Error("a message_end never reached the listener");

    const bigContent = (bigFrame.message as { content: Array<Record<string, unknown>> }).content;
    const bigWireBytes = JSON.stringify(bigFrame).length;
    const imageStripped = bigContent.length === 3
      && bigContent[0].text === "before"
      && bigContent[2].text === "after"
      && bigContent[1].type === "image"
      && bigContent[1].deferred === true
      && bigContent[1].data === undefined
      && bigWireBytes < 4096;

    const smallContent = (smallFrame.message as { content: Array<Record<string, unknown>> }).content;
    const smallKept = smallContent[0].data === "A".repeat(1024) && smallContent[0].deferred === undefined;

    // The replay ring must hold the *projected* frame too: a reconnect would
    // otherwise re-download every image the live stream had just avoided.
    const replayed: Array<Record<string, unknown>> = [];
    const unsubscribeReplay = wrapper.onEvent((event) => replayed.push(event as Record<string, unknown>), { replay: true });
    unsubscribeReplay();
    const replayBig = replayed.find((event) => event.__entryId === "entry-big");
    const replayStripped = !!replayBig && JSON.stringify(replayBig).length < 4096;

    // The source object is shared with the session file read path — the
    // projection must copy, never mutate.
    const sourceIntact = bigMessage.content[1].data === BIG;

    return {
      passed: imageStripped && smallKept && replayStripped && sourceIntact,
      imageStripped,
      smallKept,
      replayStripped,
      sourceIntact,
      bigWireBytes,
      replayFrames: replayed.length,
    };
  };

  const TIMED_OUT = { __timedOut: true } as const;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    const outcome = await Promise.race([
      scenario(),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timeoutTimer = setTimeout(() => resolve(TIMED_OUT), PROBE_TIMEOUT_MS);
      }),
    ]);
    if ("__timedOut" in outcome) {
      return NextResponse.json({ passed: false, error: "timeout" }, { status: 500 });
    }
    return NextResponse.json(outcome, { status: outcome.passed ? 200 : 500 });
  } catch (error) {
    return NextResponse.json(
      { passed: false, error: "threw", message: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    unsubscribe();
    wrapper.destroy();
  }
}