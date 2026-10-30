import { NextResponse } from "next/server";
import { AgentSessionWrapper, isSessionBusyError } from "@/lib/rpc-manager";
import type { AgentSessionLike, ModelLike, ModelRuntimeLike } from "@/lib/pi-types";

export const dynamic = "force-dynamic";

export async function GET() {
  // Gate before any AgentSessionWrapper is built: this route exists only for
  // the smoke script, so a published build answers 404 by default.
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const promptResolvers: Array<() => void> = [];
  const events: Array<{ type: string }> = [];
  const targetModel: ModelLike = { id: "target-model", provider: "smoke" };
  let currentLeafId = "source-leaf";
  let selectedModel: ModelLike = { id: "initial-model", provider: "smoke" };
  let selectedThinkingLevel = "off";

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
      return { cancelled: false };
    },
    setModel: async (model: ModelLike) => {
      selectedModel = model;
    },
    setThinkingLevel: (level: string) => {
      selectedThinkingLevel = level;
    },
    prompt: () => new Promise<void>((resolve) => promptResolvers.push(resolve)),
  } as unknown as AgentSessionLike;
  const fakeRuntime = {
    getModel: (provider: string, modelId: string) => provider === "smoke" && modelId === targetModel.id
      ? targetModel
      : undefined,
    refresh: async () => undefined,
  } as ModelRuntimeLike;
  const wrapper = new AgentSessionWrapper(fakeSession, fakeRuntime);
  const unsubscribe = wrapper.onEvent((event) => events.push({ type: event.type }));

  try {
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

    const third = await wrapper.send({ type: "prompt", message: "third" }) as { runId?: number };
    promptResolvers.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const passed = typeof first.runId === "number"
      && promptConfigApplied
      && secondWasBusy
      && promptErrorsBeforeSettle === 0
      && typeof third.runId === "number"
      && third.runId > first.runId;

    return NextResponse.json({
      passed,
      firstRunId: first.runId,
      thirdRunId: third.runId,
      promptConfigApplied,
      selectedLeafId: currentLeafId,
      selectedModel,
      selectedThinkingLevel,
      secondWasBusy,
      promptErrorsBeforeSettle,
      eventTypes: events.map((event) => event.type),
    }, { status: passed ? 200 : 500 });
  } finally {
    unsubscribe();
    wrapper.destroy();
  }
}
