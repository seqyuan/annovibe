/**
 * 模型条目的**唯一**类型定义。
 *
 * `/api/models` 的 `modelList` 元素在服务端（`lib/models-cache.ts` 的 `ModelsListItem`）、
 * hook（`hooks/useAgentSession.ts` 的 `ModelListItem`）和 composer
 * （`components/ChatInput.tsx` 的内联类型）里各自抄过一份，改动时总会漏掉一处。
 * 现在三处都从这里派生：结构只在这里维护，字段增删只改这一处。
 *
 * 只放类型，不放常量 / 函数：这个模块被纯类型导入引用，没有任何运行时开销
 * （`import type` 会被完全擦除）。
 */
export interface ModelEntry {
  /** 模型 id（与 `provider` 一起构成唯一键）。 */
  id: string;
  /** 展示名。 */
  name: string;
  provider: string;
  /** 支持的输入模态，例如 `["text", "image"]`。 */
  input?: string[];
  /** 模型是否支持思考等级（`getSupportedThinkingLevels` 的输入）。 */
  reasoning?: boolean;
  /** 上下文窗口（token 数），供 UI 显示 `200k` 一类的容量提示。 */
  contextWindow?: number;
}
