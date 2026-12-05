import { NextResponse } from "next/server";
import { AgentSessionWrapper, isSessionBusyError } from "@/lib/rpc-manager";
import type { AgentSessionLike, ModelRuntimeLike } from "@/lib/pi-types";

export const dynamic = "force-dynamic";

const PROBE_TIMEOUT_MS = 5_000;

/**
 * 15aq — 独立手动压缩期间的发送被拒为 `reason:"compacting"`，而 run 内自动压缩的 steer
 * 不受影响。判据 `busyOperations.has("compact") && activePromptRunId === null` 的接线证明：
 * 删掉 steer/follow_up 的守卫或 prompt 的 reason 分支，这里恰好变红（单测只证明纯决策）。
 */
export async function GET() {
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let compactingFlag = false;
  let releaseCompact: (() => void) | null = null;
  const promptResolvers: Array<() => void> = [];
  const steerCalls: string[] = [];

  const branch = [
    { type: "message", id: "u0", parentId: null, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "hello world" } },
    { type: "message", id: "a0", parentId: "u0", timestamp: "2026-01-01T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "hi there" }] } },
    { type: "message", id: "u1", parentId: "a0", timestamp: "2026-01-01T00:00:02Z", message: { role: "user", content: "another question" } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-01T00:00:03Z", message: { role: "assistant", content: [{ type: "text", text: "another answer" }] } },
  ];

  const fakeSession = {
    sessionId: "compaction-busy-smoke",
    sessionFile: "",
    isStreaming: false,
    get isCompacting() { return compactingFlag; },
    model: null,
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => branch,
      getLeafId: () => "a1",
    },
    settingsManager: {
      // keepRecentTokens: 0 ⇒ findCutPoint 的 historyEnd > 0，空摘要预检通过。
      getCompactionSettings: () => ({ enabled: true, reserveTokens: 0, keepRecentTokens: 0 }),
    },
    compact: () => {
      compactingFlag = true;
      return new Promise<void>((resolve) => { releaseCompact = resolve; });
    },
    steer: async (text: string) => { steerCalls.push(text); },
    followUp: async (text: string) => { steerCalls.push(`follow:${text}`); },
    prompt: (_message: string, options?: { preflightResult?: (disposition?: string) => void }) => {
      options?.preflightResult?.("started");
      return new Promise<void>((resolve) => promptResolvers.push(resolve));
    },
    abort: async () => undefined,
    dispose: () => undefined,
  } as unknown as AgentSessionLike;
  const fakeRuntime = {
    getModel: () => undefined,
    refresh: async () => undefined,
  } as ModelRuntimeLike;

  const wrapper = new AgentSessionWrapper(fakeSession, fakeRuntime);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  const busyReason = async (command: Record<string, unknown>): Promise<string | null> => {
    try {
      await wrapper.send(command);
      return null; // 没有拒绝
    } catch (error) {
      return isSessionBusyError(error) ? (error as { reason?: string }).reason ?? "missing" : `other:${(error as Error).message}`;
    }
  };

  const scenario = async () => {
    // ① 独立手动压缩：compact 挂起，activePromptRunId === null。
    const compactPromise = wrapper.send({ type: "compact" });
    await tick();
    const standaloneDuringCompact = wrapper.isStandaloneCompaction();
    const promptReason = await busyReason({ type: "prompt", message: "during compact" });
    const steerReason = await busyReason({ type: "steer", message: "during compact" });
    const followReason = await busyReason({ type: "follow_up", message: "during compact" });
    releaseCompact?.();
    compactingFlag = false;
    await compactPromise;
    await tick();
    const standaloneAfterCompact = wrapper.isStandaloneCompaction();

    // ② 非压缩 run 冲突：prompt 挂起，第二个 prompt ⇒ reason running。
    const firstPrompt = wrapper.send({ type: "prompt", message: "first" });
    await tick();
    const runningReason = await busyReason({ type: "prompt", message: "second" });

    // ③ run 内自动压缩：同一个 prompt run 仍 active，inner.isCompacting=true，
    //    但 busyOperations 只有 "prompt"（没有 "compact"）⇒ steer 必须放行。
    compactingFlag = true;
    const standaloneDuringAuto = wrapper.isStandaloneCompaction();
    let autoSteerOk = false;
    try {
      await wrapper.send({ type: "steer", message: "auto-compaction steer" });
      autoSteerOk = true;
    } catch {
      autoSteerOk = false;
    }
    compactingFlag = false;
    promptResolvers.shift()?.();
    await firstPrompt;
    await tick();

    const passed = standaloneDuringCompact === true
      && promptReason === "compacting"
      && steerReason === "compacting"
      && followReason === "compacting"
      && standaloneAfterCompact === false
      && runningReason === "running"
      && standaloneDuringAuto === false
      && autoSteerOk === true
      && steerCalls.includes("auto-compaction steer");

    wrapper.destroy();
    return {
      passed,
      standaloneDuringCompact,
      promptReason,
      steerReason,
      followReason,
      standaloneAfterCompact,
      runningReason,
      standaloneDuringAuto,
      autoSteerOk,
      steerCalls,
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
    wrapper.destroy();
  }
}