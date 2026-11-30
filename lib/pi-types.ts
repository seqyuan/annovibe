import type { BashOperations, SessionManager, SettingsManager, AgentSessionEvent } from "@earendil-works/pi-coding-agent";

export interface ContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

export interface ModelLike {
  id: string;
  provider: string;
}

export interface ToolInfo {
  name: string;
  description: string;
}

export interface ModelRuntimeLike {
  getModel(provider: string, modelId: string): ModelLike | undefined;
  refresh(options?: { allowNetwork?: boolean }): Promise<unknown>;
}

export interface ExtensionToolLike {
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ): Promise<unknown>;
}

export interface NavigateTreeResult {
  editorText?: string;
  cancelled: boolean;
  aborted?: boolean;
}

export interface AgentSessionLike {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly pendingMessageCount?: number;
  readonly autoCompactionEnabled: boolean;
  readonly autoRetryEnabled: boolean;
  readonly model: ModelLike | undefined;
  /** pi's rendered system prompt (getter; pi >= 1.4). */
  readonly systemPrompt?: string;
  /** Current thinking level (getter; pi >= 1.4). */
  readonly thinkingLevel?: string;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly agent: { state?: { systemPrompt?: string; thinkingLevel?: string } };

  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
  prompt(text: string, options?: {
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    /**
     * Called only when the prompt was accepted; the disposition says how it was
     * dispatched (pi >= 1.4). Rejections throw from prompt() instead.
     */
    preflightResult?: (disposition: "started" | "queued" | "handled") => void;
  }): Promise<void>;
  abort(): Promise<void>;
  setModel(model: ModelLike): Promise<void>;
  navigateTree(targetId: string, options?: { summarize?: boolean }): Promise<NavigateTreeResult>;
  setThinkingLevel(level: string): void;
  compact(customInstructions?: string): Promise<unknown>;
  setAutoCompactionEnabled(enabled: boolean): void;
  setAutoRetryEnabled(enabled: boolean): void;
  sendCustomMessage?(
    message: { customType: string; content: string; display: boolean; details?: unknown },
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): Promise<void>;
  steer(
    text: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: { source?: "interactive" | "rpc" | "extension" },
  ): Promise<"handled" | "queued">;
  followUp(
    text: string,
    images?: Array<{ type: "image"; data: string; mimeType: string }>,
    options?: { source?: "interactive" | "rpc" | "extension" },
  ): Promise<"handled" | "queued">;
  getSteeringMessages?(): readonly string[];
  getFollowUpMessages?(): readonly string[];
  clearQueue?(): unknown;
  readonly isBashRunning?: boolean;
  executeBash?(
    command: string,
    onChunk?: (chunk: string) => void,
    options?: { excludeFromContext?: boolean; operations?: BashOperations },
  ): Promise<{
    output: string;
    exitCode: number | undefined;
    cancelled: boolean;
    truncated: boolean;
    fullOutputPath?: string;
  }>;
  abortBash?(): void;
  dispose?(): void;
  getAllTools(): ToolInfo[];
  getActiveToolNames(): string[];
  setActiveToolsByName(names: string[]): void;
  getToolDefinition?(name: string): ExtensionToolLike | undefined;
  readonly extensionRunner?: {
    createContext?: () => unknown;
    getRegisteredCommands?(): Array<{ invocationName: string; description?: string }>;
    setUIContext?(uiContext: unknown, mode?: string): void;
  };
  bindExtensions?(bindings: unknown): Promise<void>;
  reload?(options?: unknown): Promise<void>;
  readonly promptTemplates?: ReadonlyArray<{ name: string; description?: string }>;
  readonly resourceLoader?: {
    getSkills?(): { skills: Array<{ name: string; description?: string; disableModelInvocation?: boolean }> };
  };
  abortCompaction(): void;
  getContextUsage(): ContextUsage | undefined;
}
