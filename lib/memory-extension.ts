import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type RecallResult,
  formatRecallResults,
  getMemoryStoreInfo,
  recallMemories,
  reflectMemories,
  retainMemory,
} from "./memory-runtime";

interface RetainParams {
  items: Array<{
    content: string;
    context?: string;
    importance?: number;
    memoryType?: "fact" | "context" | "preference" | "decision" | "note";
  }>;
}

interface RecallParams {
  query: string;
  limit?: number;
}

interface ReflectParams {
  query: string;
  context?: string;
  limit?: number;
}

interface RetainToolDetails {
  schema: "annovibe.memory.retain.v1";
  stored: Array<{
    id: string;
    content: string;
    timestamp: string;
    importance: number;
    veracity: "unknown" | "tool" | "user";
    memoryType: "fact" | "context" | "preference" | "decision" | "note";
    source: string;
    sessionId: string;
    cwd: string;
    metadata: Record<string, string | number | boolean | null>;
  }>;
  store: { filePath: string; count: number };
}

interface RecallToolDetails {
  schema: "annovibe.memory.recall.v1";
  results: RecallResult[];
  store: { filePath: string; count: number };
}

interface ReflectToolDetails {
  schema: "annovibe.memory.reflect.v1";
  results: RecallResult[];
  store: { filePath: string; count: number };
}

function ownerSessionId(ctx: ExtensionContext): string {
  return ctx.sessionManager.getSessionId();
}

export function registerAnnoVibeMemoryExtension(pi: ExtensionAPI): void {
  pi.registerTool(defineTool({
    name: "retain",
    label: "Retain",
    description: "Store important facts in project memory for later recall.",
    promptSnippet: "Store stable project facts, decisions, or preferences in memory.",
    promptGuidelines: [
      "Use retain when the user or tool output reveals durable project facts worth remembering.",
      "Prefer a few compact factual items over dumping whole conversations.",
      "Set higher importance for decisions, stable paths, or repeated user preferences.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      items: Type.Array(Type.Object({
        content: Type.String({ description: "Information to remember." }),
        context: Type.Optional(Type.String({ description: "Short source context for the memory." })),
        importance: Type.Optional(Type.Number({ description: "Priority from 0 to 1." })),
        memoryType: Type.Optional(Type.Union([
          Type.Literal("fact"),
          Type.Literal("context"),
          Type.Literal("preference"),
          Type.Literal("decision"),
          Type.Literal("note"),
        ], { description: "Memory category." })),
      }), { minItems: 1 }),
    }),
    async execute(_toolCallId: string, params: RetainParams, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const sessionId = ownerSessionId(ctx);
      const stored = [];
      for (const item of params.items) {
        const record = await retainMemory({
          content: item.content,
          importance: item.importance,
          sessionId,
          cwd: ctx.cwd,
          memoryType: item.memoryType,
          metadata: {
            context: item.context ?? null,
            tool: "retain",
          },
        });
        stored.push(record);
      }
      const store = getMemoryStoreInfo(ctx.cwd);
      return {
        content: [{ type: "text" as const, text: `${stored.length} ${stored.length === 1 ? "memory" : "memories"} stored.` }],
        details: {
          schema: "annovibe.memory.retain.v1",
          stored,
          store,
        } satisfies RetainToolDetails,
      };
    },
  }));

  pi.registerTool(defineTool({
    name: "recall",
    label: "Recall",
    description: "Search project memory for relevant prior context.",
    promptSnippet: "Search project memory for prior facts or decisions relevant to the current task.",
    promptGuidelines: [
      "Use recall before repeating project discovery work across sessions.",
      "Ask focused natural-language queries that mention the project, file, sample, or analysis concept.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      query: Type.String({ description: "Natural-language memory search query." }),
      limit: Type.Optional(Type.Number({ description: "Maximum results to return." })),
    }),
    async execute(_toolCallId: string, params: RecallParams, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const results = recallMemories(ctx.cwd, params.query, params.limit ?? 5);
      const store = getMemoryStoreInfo(ctx.cwd);
      if (results.length === 0) {
        return {
          content: [{ type: "text" as const, text: "No relevant memories found." }],
          details: { schema: "annovibe.memory.recall.v1", results: [], store } satisfies RecallToolDetails,
        };
      }
      return {
        content: [{ type: "text" as const, text: `Found ${results.length} relevant ${results.length === 1 ? "memory" : "memories"}:\n\n${formatRecallResults(results)}` }],
        details: {
          schema: "annovibe.memory.recall.v1",
          results,
          store,
        } satisfies RecallToolDetails,
      };
    },
  }));

  pi.registerTool(defineTool({
    name: "reflect",
    label: "Reflect",
    description: "Synthesize an answer from recalled project memory.",
    promptSnippet: "Synthesize a concise answer grounded in remembered project context.",
    promptGuidelines: [
      "Use reflect when the user asks for a summary or reminder that depends on past project memory.",
      "Keep the answer grounded in recalled memories; do not invent facts not present in memory.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      query: Type.String({ description: "Question to answer from project memory." }),
      context: Type.Optional(Type.String({ description: "Optional extra context to bias the reflection." })),
      limit: Type.Optional(Type.Number({ description: "Maximum recall results to use." })),
    }),
    async execute(_toolCallId: string, params: ReflectParams, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionContext) {
      const reflection = reflectMemories(ctx.cwd, params.query, params.context, params.limit ?? 5);
      const store = getMemoryStoreInfo(ctx.cwd);
      return {
        content: [{ type: "text" as const, text: reflection.answer }],
        details: {
          schema: "annovibe.memory.reflect.v1",
          results: reflection.results,
          store,
        } satisfies ReflectToolDetails,
      };
    },
  }));
}
