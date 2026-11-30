import { NextResponse } from "next/server";
import { AgentSessionWrapper, isSessionBusyError } from "@/lib/rpc-manager";
import type { AgentSessionLike, ModelLike, ModelRuntimeLike } from "@/lib/pi-types";

export const dynamic = "force-dynamic";

/**
 * A probe that hangs is worse than a probe that fails: `test:api` would sit on the
 * HTTP call until its own timeout and report "no response" instead of the broken
 * assertion. Measured once already (§27) — never again without this bound.
 */
const PROBE_TIMEOUT_MS = 5_000;

export async function GET() {
  // Gate before any AgentSessionWrapper is built: this route exists only for
  // the smoke script, so a published build answers 404 by default.
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const promptResolvers: Array<() => void> = [];
  const promptMessages: string[] = [];
  const events: Array<{ type: string }> = [];
  let disposeCalls = 0;
  const targetModel: ModelLike = { id: "target-model", provider: "smoke" };
  let currentLeafId = "source-leaf";
  let selectedModel: ModelLike = { id: "initial-model", provider: "smoke" };
  let selectedThinkingLevel = "off";
  // The admission window is the `await` inside `navigateTree`. Holding it open is
  // what lets the probe land an `abort` / `destroy()` *between* the reservation and
  // `inner.prompt()` — the window no timing-based test can hit reliably.
  let navigationGate: Promise<void> | null = null;
  let notifyNavigationEntered: (() => void) | null = null;

  const fakeSession = {
    sessionId: "prompt-admission-smoke",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    get model() { return selectedModel; },
    agent: { state: { thinkingLevel: selectedThinkingLevel } },
    sessionManager: {
      getLeafId: () => currentLeafId,
    },
    navigateTree: async (targetId: string) => {
      currentLeafId = targetId;
      const gate = navigationGate;
      if (gate) {
        notifyNavigationEntered?.();
        await gate;
      }
      return { cancelled: false };
    },
    abort: async () => undefined,
    dispose: () => { disposeCalls += 1; },
    setModel: async (model: ModelLike) => {
      selectedModel = model;
    },
    setThinkingLevel: (level: string) => {
      selectedThinkingLevel = level;
    },
    // pi 1.4 calls `options.preflightResult()` once the prompt is accepted, and
    // `send({type:"prompt"})` **awaits that callback** before returning `{runId}`
    // (`lib/rpc-manager.ts:866-912`). This fake used to ignore it, so the whole route
    // hung for ever — measured 2026-11-11: `curl -m 10` → no response, `http=000`.
    // It was invisible because this route was never wired into `test:api` and the
    // smoke flag is off for that server (docs/tech-debt.md §27).
    // Signature matches pi's: `(disposition) => void` (`lib/pi-types.ts`). Calling it
    // with `"started"` is what pi does, and it keeps this fake really assignable
    // instead of leaning on the `as unknown as` cast below.
    prompt: (_message: string, options?: { preflightResult?: (disposition?: string) => void }) => {
      promptMessages.push(_message);
      options?.preflightResult?.("started");
      return new Promise<void>((resolve) => promptResolvers.push(resolve));
    },
  } as unknown as AgentSessionLike;
  const fakeRuntime = {
    getModel: (provider: string, modelId: string) => provider === "smoke" && modelId === targetModel.id
      ? targetModel
      : undefined,
    refresh: async () => undefined,
  } as ModelRuntimeLike;
  const wrapper = new AgentSessionWrapper(fakeSession, fakeRuntime);
  const unsubscribe = wrapper.onEvent((event) => events.push({ type: event.type }));

  const scenario = async () => {
    // After a timeout the race is over but this function keeps running; touching a
    // destroyed wrapper re-arms its idle timer (`resetIdleTimer()` is the first line of
    // `send()`) and can leave a ten-minute timer chain behind on a long-lived server.
    const assertAlive = () => {
      if (!wrapper.isAlive()) throw new Error("probe abandoned after timeout");
    };
    assertAlive();
    const first = await wrapper.send({
      type: "prompt",
      message: "first",
      leafId: "target-leaf",
      provider: "smoke",
      modelId: targetModel.id,
      thinkingLevel: "high",
    }) as { runId?: number };
    const promptConfigApplied = currentLeafId === "target-leaf"
      && selectedModel.id === targetModel.id
      && selectedThinkingLevel === "high";

    let secondWasBusy = false;
    try {
      await wrapper.send({ type: "prompt", message: "second" });
    } catch (error) {
      secondWasBusy = isSessionBusyError(error);
    }

    const promptErrorsBeforeSettle = events.filter((event) => event.type === "prompt_error").length;
    promptResolvers.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    assertAlive();
    const third = await wrapper.send({ type: "prompt", message: "third" }) as { runId?: number };
    promptResolvers.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const passed = typeof first.runId === "number"
      && promptConfigApplied
      && secondWasBusy
      && promptErrorsBeforeSettle === 0
      && typeof third.runId === "number"
      && third.runId > first.runId;

    // --- the admission window itself: Stop / death between reserve and prompt ---
    // Both scenarios keep the navigation await open, land the cancellation, then
    // release it. The fence must reject the send AND keep `inner.prompt()` from
    // being called at all — a rejected send that still started the run would be
    // the same bug with a nicer error message.
    const cancelDuringAdmission = async (
      message: string,
      cancel: () => void | Promise<void>,
    ): Promise<{ code?: string; started: boolean; errors: number }> => {
      const errorsBefore = events.filter((event) => event.type === "prompt_error").length;
      const entered = new Promise<void>((resolve) => { notifyNavigationEntered = resolve; });
      let release!: () => void;
      navigationGate = new Promise<void>((resolve) => { release = resolve; });
      const settled = wrapper.send({ type: "prompt", message, leafId: `${message}-leaf` })
        .then(() => ({ code: undefined as string | undefined }), (error: unknown) => ({
          code: (error as { code?: string })?.code,
        }));
      await entered;
      await cancel();
      release();
      navigationGate = null;
      notifyNavigationEntered = null;
      const outcome = await settled;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        code: outcome.code,
        started: promptMessages.includes(message),
        errors: events.filter((event) => event.type === "prompt_error").length - errorsBefore,
      };
    };

    const aborted = await cancelDuringAdmission("aborted-mid-admission", async () => {
      await wrapper.send({ type: "abort" });
    });
    const abortFenceHeld = aborted.code === "PROMPT_ADMISSION_CANCELLED"
      && !aborted.started
      && aborted.errors === 0;

    // Death is the other half: `destroy()` fans `session_detached` out and clears
    // the listeners, so a prompt started afterwards would run with nobody watching.
    const destroyed = await cancelDuringAdmission("destroyed-mid-admission", () => { wrapper.destroy(); });
    const destroyFenceHeld = destroyed.code === "PROMPT_ADMISSION_CANCELLED"
      && !destroyed.started
      && destroyed.errors === 0;

    // --- death must also release what the SDK owns ---
    // pi 1.4's `dispose()` aborts retry/compaction/bash and runs
    // `cleanupSessionResources()` (today: the Codex WebSocket closer). A wrapper
    // that only unsubscribes leaves those alive for the life of the process.
    const sdkDisposedOnce = disposeCalls === 1;
    wrapper.destroy();
    const disposeIdempotent = disposeCalls === 1;

    // `cleanupSessionResources()` raises an AggregateError when a closer fails.
    // That must not keep `session_detached` from the SSE listeners: without it the
    // browser sits on a listener list nobody publishes to.
    const throwingEvents: string[] = [];
    const throwingWrapper = new AgentSessionWrapper({
      sessionId: "prompt-admission-smoke-throwing",
      sessionFile: "",
      dispose: () => { throw new AggregateError([new Error("close failed")], "cleanup failed"); },
    } as unknown as AgentSessionLike, fakeRuntime);
    const unsubscribeThrowing = throwingWrapper.onEvent((event) => throwingEvents.push(event.type));
    throwingWrapper.destroy();
    unsubscribeThrowing();
    const disposeThrowContained = throwingEvents.includes("session_detached");

    return {
      passed: passed && abortFenceHeld && destroyFenceHeld
        && sdkDisposedOnce && disposeIdempotent && disposeThrowContained,
      firstRunId: first.runId,
      thirdRunId: third.runId,
      promptConfigApplied,
      selectedLeafId: currentLeafId,
      selectedModel,
      selectedThinkingLevel,
      secondWasBusy,
      promptErrorsBeforeSettle,
      abortFenceHeld,
      destroyFenceHeld,
      sdkDisposedOnce,
      disposeIdempotent,
      disposeThrowContained,
      disposeCalls,
      aborted,
      destroyed,
      eventTypes: events.map((event) => event.type),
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
      return NextResponse.json(
        { passed: false, error: "timeout", hint: "a prompt was never admitted — did the fake session stop calling preflightResult()?" },
        { status: 500 },
      );
    }
    return NextResponse.json(outcome, { status: outcome.passed ? 200 : 500 });
  } catch (error) {
    // A throw used to escape as Next's own 500 HTML page; `15aa` only keeps 160 chars of
    // the body, so an HTML head told the reader nothing.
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
