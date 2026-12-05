"use client";

import { useEffect, useRef, useState } from "react";
import { useAgentSession } from "@/hooks/useAgentSession";
import { MessageView } from "@/components/MessageView";
import type { AgentMessage, SessionInfo } from "@/lib/types";

const SESSION_ID = "session-stream-smoke";
const CWD = "/tmp/annovibe-session-stream-smoke";
const BASE_USER: AgentMessage = { role: "user", content: "baseline", timestamp: 1 };
const FINAL_ASSISTANT: AgentMessage = {
  role: "assistant",
  content: [{ type: "text", text: "remote completion" }],
  provider: "smoke",
  model: "smoke-model",
  timestamp: 2,
};
const CONFLICT_ASSISTANT: AgentMessage = {
  role: "assistant",
  content: [{ type: "text", text: "remote progress before conflict" }],
  provider: "smoke",
  model: "smoke-model",
  timestamp: 3,
};
const ERROR_ASSISTANT: AgentMessage = {
  role: "assistant",
  content: [],
  provider: "smoke",
  model: "smoke-model",
  stopReason: "error",
  errorMessage: "stream_read_error",
  timestamp: 2,
};
const SESSION_INFO: SessionInfo = {
  id: SESSION_ID,
  path: "/tmp/session-stream-smoke.jsonl",
  cwd: CWD,
  created: new Date(0).toISOString(),
  modified: new Date(0).toISOString(),
  messageCount: 1,
  firstMessage: "baseline",
  origin: "root",
};

interface SmokeControls {
  remoteStart: () => void;
  remoteToolStart: () => void;
  remoteFinish: () => void;
  remoteFinishWithStaleRead: () => void;
  remoteFail: () => void;
  remotePromptError: () => void;
  prepareConcurrentPrompt: () => void;
  streamCount: () => number;
  lastPromptModel: () => string | null;
  startStandaloneCompaction: () => void;
  finishStandaloneCompaction: () => void;
  emitCompactionRetry: () => void;
  promptPostCount: () => number;
}

declare global {
  interface Window {
    __sessionStreamSmoke?: SmokeControls;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function SessionStreamFixture() {
  const state = useAgentSession({ session: SESSION_INFO, newSessionCwd: null });
  const assistantCount = state.messages.filter((message) => message.role === "assistant").length;
  const maxAssistantCountRef = useRef(0);
  const [assistantCountRegressed, setAssistantCountRegressed] = useState(false);
  const conflictOptimisticCount = state.messages.filter((message) =>
    message.role === "user" && message.content === "concurrent prompt",
  ).length;
  const phase = state.agentPhase?.kind ?? "idle";

  useEffect(() => {
    if (assistantCount < maxAssistantCountRef.current) {
      setAssistantCountRegressed(true);
      return;
    }
    maxAssistantCountRef.current = assistantCount;
  }, [assistantCount]);

  return (
    <main style={{ padding: 24, fontFamily: "sans-serif" }}>
      <h1>Session stream smoke</h1>
      <div data-smoke-running={state.agentRunning ? "true" : "false"}>{state.agentRunning ? "running" : "idle"}</div>
      <div data-smoke-message-count={state.messages.length}>{state.messages.length}</div>
      <div data-smoke-assistant-count={assistantCount}>{assistantCount}</div>
      <div data-smoke-assistant-regressed={assistantCountRegressed ? "true" : "false"}>
        {assistantCountRegressed ? "regressed" : "stable"}
      </div>
      <div data-smoke-conflict-optimistic-count={conflictOptimisticCount}>{conflictOptimisticCount}</div>
      <div data-smoke-error={state.agentError ?? "none"}>{state.agentError ?? "none"}</div>
      <div data-smoke-phase={phase}>{phase}</div>
      <div data-smoke-held-count={state.heldSubmissions.length}>{state.heldSubmissions.length}</div>
      <div data-smoke-compact-retry={state.compactRetry?.attempt ?? "none"}>{state.compactRetry?.attempt ?? "none"}</div>
      <button type="button" onClick={() => void state.handleSend("held probe message")}>Send held probe</button>
      <button type="button" onClick={() => window.__sessionStreamSmoke?.remoteStart()}>Remote start</button>
      <button type="button" onClick={() => window.__sessionStreamSmoke?.remoteToolStart()}>Remote tool start</button>
      <button type="button" onClick={() => window.__sessionStreamSmoke?.remoteFinish()}>Remote finish</button>
      <button type="button" onClick={() => window.__sessionStreamSmoke?.remoteFinishWithStaleRead()}>Remote finish with stale read</button>
      <button type="button" onClick={() => window.__sessionStreamSmoke?.remoteFail()}>Remote fail</button>
      <button type="button" onClick={() => window.__sessionStreamSmoke?.remotePromptError()}>Prompt error</button>
      <button type="button" onClick={() => {
        window.__sessionStreamSmoke?.prepareConcurrentPrompt();
        void state.handleSend("concurrent prompt");
      }}>Concurrent prompt</button>
      <section style={{ marginTop: 24, maxWidth: 760 }}>
        {state.messages.map((message, index) => (
          <MessageView key={index} message={message} />
        ))}
      </section>
    </main>
  );
}

export default function SessionStreamSmokePage() {
  const [ready, setReady] = useState(false);
  const [fixtureMounted, setFixtureMounted] = useState(true);

  useEffect(() => {
    const originalFetch = window.fetch.bind(window);
    const OriginalEventSource = window.EventSource;
    let runtimeRunning = false;
    let rejectNextPromptAsBusy = false;
    let lastPromptCommand: { provider?: string; modelId?: string } | null = null;
    let runtimePhase: "idle" | "waiting_model" | "streaming" | "running_tools" = "idle";
    let activeTools: Array<{ id: string; name: string }> = [];
    let fileMessages: AgentMessage[] = [BASE_USER];
    let fileEntryIds = ["entry-user"];
    let staleSessionReadCount = 0;
    // P1/P2a：独立手动压缩与摘要重试的可控状态。
    let standaloneCompaction = false;
    let isCompacting = false;
    let promptPostCount = 0;
    const runningListeners = new Set<(ids: string[]) => void>();
    const streamControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
    const encoder = new TextEncoder();

    class MockEventSource {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSED = 2;
      readonly url: string;
      readonly withCredentials = false;
      readyState = 1;
      onopen: ((this: EventSource, ev: Event) => unknown) | null = null;
      onmessage: ((this: EventSource, ev: MessageEvent) => unknown) | null = null;
      onerror: ((this: EventSource, ev: Event) => unknown) | null = null;
      static instances = new Set<MockEventSource>();

      constructor(url: string | URL) {
        this.url = String(url);
        MockEventSource.instances.add(this);
        window.setTimeout(() => {
          this.onopen?.call(this as unknown as EventSource, new Event("open"));
          this.emitRunning();
        }, 0);
      }

      close() {
        this.readyState = 2;
        MockEventSource.instances.delete(this);
      }

      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() { return true; }

      emitRunning() {
        if (this.readyState !== 1 || !this.url.includes("/api/agent/running/events")) return;
        this.onmessage?.call(this as unknown as EventSource, new MessageEvent("message", {
          data: JSON.stringify({
            type: "running",
            runningSessionIds: runtimeRunning ? [SESSION_ID] : [],
          }),
        }));
      }
    }

    const emitRunning = () => {
      const ids = runtimeRunning ? [SESSION_ID] : [];
      for (const listener of runningListeners) listener(ids);
      for (const source of MockEventSource.instances) source.emitRunning();
    };
    const emitAgentEvent = (eventId: string, event: Record<string, unknown>) => {
      const frame = encoder.encode(`id: ${eventId}\ndata: ${JSON.stringify(event)}\n\n`);
      for (const controller of streamControllers) controller.enqueue(frame);
    };

    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes(`/api/agent/${SESSION_ID}/events`)) {
        let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            streamControllers.add(controller);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "connected", sessionId: SESSION_ID })}\n\n`));
          },
          cancel() {
            if (streamController) streamControllers.delete(streamController);
            streamController = null;
          },
        });
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.includes(`/api/sessions/${SESSION_ID}`)) {
        const useStaleBaseline = staleSessionReadCount > 0;
        if (useStaleBaseline) staleSessionReadCount -= 1;
        const responseMessages = useStaleBaseline ? [BASE_USER] : fileMessages;
        const responseEntryIds = useStaleBaseline ? ["entry-user"] : fileEntryIds;
        if (useStaleBaseline) {
          await new Promise((resolve) => window.setTimeout(resolve, 75));
        }
        return jsonResponse({
          sessionId: SESSION_ID,
          filePath: SESSION_INFO.path,
          info: SESSION_INFO,
          tree: [],
          leafId: responseEntryIds[responseEntryIds.length - 1] ?? null,
          context: {
            messages: responseMessages,
            entryIds: responseEntryIds,
            thinkingLevel: "off",
            model: { provider: "smoke", modelId: "smoke-model" },
          },
          totalMessages: responseMessages.length,
          hasMore: false,
          agentState: {
            running: runtimeRunning,
            state: {
              isStreaming: runtimePhase === "streaming",
              isCompacting,
              standaloneCompaction,
              phase: runtimePhase,
              activeTools,
              thinkingLevel: "off",
              contextUsage: null,
            },
          },
        });
      }
      if (url.endsWith(`/api/agent/${SESSION_ID}`) && method === "GET") {
        return jsonResponse({
          running: runtimeRunning,
          state: {
            isStreaming: runtimePhase === "streaming",
            isCompacting,
            standaloneCompaction,
            phase: runtimePhase,
            activeTools,
            thinkingLevel: "off",
            contextUsage: null,
          },
        });
      }
      if (url.endsWith(`/api/agent/${SESSION_ID}/prepare`) && method === "POST") {
        return jsonResponse({ ok: true, sessionId: SESSION_ID });
      }
      if (url.endsWith(`/api/agent/${SESSION_ID}`) && method === "POST") {
        const command = JSON.parse(String(init?.body ?? "{}")) as { type?: string; provider?: string; modelId?: string };
        if (command.type === "prompt") { lastPromptCommand = command; promptPostCount += 1; }
        if (command.type === "prompt" && rejectNextPromptAsBusy) {
          rejectNextPromptAsBusy = false;
          fileMessages = [...fileMessages, CONFLICT_ASSISTANT];
          fileEntryIds = [...fileEntryIds, "entry-assistant-conflict"];
          emitAgentEvent("smoke-epoch:conflict", {
            type: "message_end",
            message: CONFLICT_ASSISTANT,
            __entryId: "entry-assistant-conflict",
          });
          return jsonResponse({ error: "Session is already processing", code: "SESSION_BUSY" }, 409);
        }
        return jsonResponse({ success: true, data: command.type === "get_tools" ? [] : null });
      }
      if (url === "/api/models" || url.endsWith("/api/models")) {
        return jsonResponse({
          models: { "smoke:smoke-model": "Smoke model" },
          modelList: [{ id: "smoke-model", name: "Smoke model", provider: "smoke" }],
          defaultModel: { provider: "smoke", modelId: "smoke-model" },
        });
      }
      return originalFetch(input as RequestInfo, init);
    };

    Object.defineProperty(window, "EventSource", {
      configurable: true,
      writable: true,
      value: MockEventSource as unknown as typeof EventSource,
    });

    window.__annovibeRunningSessionSubscribe = (listener) => {
      runningListeners.add(listener);
      listener(runtimeRunning ? [SESSION_ID] : []);
      return () => runningListeners.delete(listener);
    };

    window.__sessionStreamSmoke = {
      remoteStart() {
        runtimeRunning = true;
        runtimePhase = "waiting_model";
        activeTools = [];
        emitRunning();
      },
      remoteToolStart() {
        runtimeRunning = true;
        runtimePhase = "running_tools";
        activeTools = [{ id: "tool-background", name: "bash" }];
        emitRunning();
      },
      remoteFinish() {
        fileMessages = [BASE_USER, FINAL_ASSISTANT];
        fileEntryIds = ["entry-user", "entry-assistant"];
        runtimeRunning = false;
        runtimePhase = "idle";
        activeTools = [];
        emitAgentEvent("smoke-epoch:1", {
          type: "message_end",
          message: FINAL_ASSISTANT,
          __entryId: "entry-assistant",
        });
        emitAgentEvent("smoke-epoch:2", { type: "agent_end" });
        emitRunning();
      },
      remoteFinishWithStaleRead() {
        fileMessages = [BASE_USER, FINAL_ASSISTANT];
        fileEntryIds = ["entry-user", "entry-assistant"];
        staleSessionReadCount = 1;
        runtimeRunning = false;
        runtimePhase = "idle";
        activeTools = [];
        emitAgentEvent("smoke-epoch:stale:1", {
          type: "message_end",
          message: FINAL_ASSISTANT,
          __entryId: "entry-assistant",
        });
        emitAgentEvent("smoke-epoch:stale:2", { type: "agent_end" });
        emitRunning();
      },
      remoteFail() {
        fileMessages = [BASE_USER, ERROR_ASSISTANT];
        fileEntryIds = ["entry-user", "entry-assistant-error"];
        runtimeRunning = false;
        runtimePhase = "idle";
        activeTools = [];
        emitAgentEvent("smoke-epoch:error:1", {
          type: "message_end",
          message: ERROR_ASSISTANT,
          __entryId: "entry-assistant-error",
        });
        emitAgentEvent("smoke-epoch:error:2", { type: "agent_end" });
        emitRunning();
      },
      remotePromptError() {
        runtimeRunning = false;
        runtimePhase = "idle";
        activeTools = [];
        emitAgentEvent("smoke-epoch:prompt-error", {
          type: "prompt_error",
          error: "No API key configured for smoke provider",
        });
        emitRunning();
      },
      prepareConcurrentPrompt() {
        runtimeRunning = true;
        runtimePhase = "waiting_model";
        activeTools = [];
        rejectNextPromptAsBusy = true;
      },
      streamCount() {
        return streamControllers.size;
      },
      lastPromptModel() {
        return lastPromptCommand?.provider && lastPromptCommand.modelId
          ? `${lastPromptCommand.provider}/${lastPromptCommand.modelId}`
          : null;
      },
      startStandaloneCompaction() {
        standaloneCompaction = true;
        isCompacting = true;
        runtimeRunning = true;
        runtimePhase = "waiting_model";
        activeTools = [];
        emitAgentEvent("smoke-epoch:compact-start", { type: "compaction_start", reason: "manual" });
        emitRunning();
      },
      finishStandaloneCompaction() {
        standaloneCompaction = false;
        isCompacting = false;
        runtimeRunning = false;
        runtimePhase = "idle";
        activeTools = [];
        emitAgentEvent("smoke-epoch:compact-end", { type: "compaction_end", reason: "manual", aborted: false });
        emitRunning();
      },
      emitCompactionRetry() {
        emitAgentEvent("smoke-epoch:compact-retry", {
          type: "summarization_retry_scheduled",
          attempt: 2,
          maxAttempts: 5,
          delayMs: 1000,
          errorMessage: "rate limited",
        });
      },
      promptPostCount() {
        return promptPostCount;
      },
    };

    setReady(true);
    return () => {
      delete window.__sessionStreamSmoke;
      delete window.__annovibeRunningSessionSubscribe;
      runningListeners.clear();
      window.fetch = originalFetch;
      Object.defineProperty(window, "EventSource", {
        configurable: true,
        writable: true,
        value: OriginalEventSource,
      });
      for (const controller of streamControllers) {
        try { controller.close(); } catch { /* already closed */ }
      }
      streamControllers.clear();
    };
  }, []);

  return ready ? (
    <>
      <button type="button" onClick={() => setFixtureMounted((mounted) => !mounted)}>
        {fixtureMounted ? "Switch away" : "Switch back"}
      </button>
      {fixtureMounted ? <SessionStreamFixture /> : <div data-smoke-switched-away>away</div>}
    </>
  ) : null;
}
