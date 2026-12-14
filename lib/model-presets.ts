/**
 * 「添加模型向导」的端点预设 —— 纯模块，零 import。
 *
 * 预设只服务**自定义 / 中转** provider 的创建漏斗：官方 provider（deepseek / moonshotai /
 * zai …）在 SDK 目录里已有完整元数据，picker 精选卡直接配 key 即可；向导预设的价值是
 * 把「baseUrl + API 格式 + compat」这套容易配错的组合变成一次选择。
 *
 * 两条口径：
 * - 官方端点的 baseUrl **照抄 SDK 目录实测值**（含 /v1 与否的形状差异：deepseek 不带 /v1，
 *   moonshot-cn 带），compat 留空 —— pi 1.8 `detectCompat()` 按 provider/baseUrl 自动识别，
 *   显式写反而会在端点迁移时变成过期的硬编码。
 * - 中转预设 baseUrl 为空（用户填），compat **显式携带** thinkingFormat —— 中转 URL
 *   不在 pi 的自动识别范围里，这正是 DeepSeek compat 开关存在的理由。
 *
 * GLM 官方预设用 open.bigmodel.cn（按量端点）而不是目录里 zai 的 coding 端点：
 * 向导面向按量 API key 用户；coding 订阅走 picker 的 OAuth/精选卡。
 */

export type WizardApi =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

/** 与 `components/ModelsConfig.tsx` 的 API_OPTIONS 同集（测试钉住）。 */
export const WIZARD_API_OPTIONS: readonly WizardApi[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

export interface ModelPreset {
  id: string;
  label: string;
  description: string;
  api: WizardApi;
  /** 空串 = 中转 / 自定义，用户必须填。 */
  baseUrl: string;
  /** 逐模型写入的 compat（中转格式需要；官方端点留空靠 pi 自动识别）。 */
  compat?: Record<string, unknown>;
  modelIdPlaceholder: string;
}

const DEEPSEEK_RELAY_COMPAT = {
  thinkingFormat: "deepseek",
  requiresReasoningContentOnAssistantMessages: true,
} as const;

export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek 官方",
    description: "api.deepseek.com · pi 自动识别思考格式",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    modelIdPlaceholder: "deepseek-v4-flash",
  },
  {
    id: "deepseek-relay",
    label: "DeepSeek 中转",
    description: "自定义 Base URL · 显式 reasoning_content 兼容",
    api: "openai-completions",
    baseUrl: "",
    compat: { ...DEEPSEEK_RELAY_COMPAT },
    modelIdPlaceholder: "deepseek-v4-pro",
  },
  {
    id: "kimi",
    label: "Kimi / Moonshot 官方",
    description: "api.moonshot.cn · pi 自动识别思考格式",
    api: "openai-completions",
    baseUrl: "https://api.moonshot.cn/v1",
    modelIdPlaceholder: "kimi-k2.6",
  },
  {
    id: "kimi-relay",
    label: "Kimi 中转",
    description: "自定义 Base URL · Moonshot 用 DeepSeek 思考格式",
    api: "openai-completions",
    baseUrl: "",
    compat: { ...DEEPSEEK_RELAY_COMPAT },
    modelIdPlaceholder: "kimi-k3",
  },
  {
    id: "glm",
    label: "GLM / 智谱官方",
    description: "open.bigmodel.cn 按量端点 · pi 自动识别 zai 格式",
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    modelIdPlaceholder: "glm-5.4",
  },
  {
    id: "glm-relay",
    label: "GLM 中转",
    description: "自定义 Base URL · 显式 zai 思考格式",
    api: "openai-completions",
    baseUrl: "",
    compat: { thinkingFormat: "zai" },
    modelIdPlaceholder: "glm-5.3",
  },
  {
    id: "bailian",
    label: "百炼 · 阿里云 DashScope",
    description: "OpenAI 兼容按量端点 · 可探测导入模型列表",
    api: "openai-completions",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    modelIdPlaceholder: "qwen3.6-plus",
  },
  {
    id: "anthropic-relay",
    label: "Anthropic 协议中转",
    description: "anthropic-messages 格式 · 探测导入不适用，手动声明模型",
    api: "anthropic-messages",
    baseUrl: "",
    modelIdPlaceholder: "claude-sonnet-4-6",
  },
  {
    id: "google",
    label: "Google Gemini",
    description: "google-generative-ai 格式 · 官方端点",
    api: "google-generative-ai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    modelIdPlaceholder: "gemini-3-pro",
  },
  {
    id: "openai-compatible",
    label: "自定义 OpenAI 兼容",
    description: "任意 OpenAI 兼容端点 · 完全手动",
    api: "openai-completions",
    baseUrl: "",
    modelIdPlaceholder: "model-id",
  },
];

export function presetById(id: string | null | undefined): ModelPreset | undefined {
  return MODEL_PRESETS.find((preset) => preset.id === id);
}

/** 向导 provider 名的字符集（与 ModelsConfig 的 renameProvider 同口径）。 */
export function isValidProviderName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name);
}

/**
 * 新 provider 的默认名：预设 id 起步，重名加序号。
 * 与 `addCustomProvider` 的 `new-provider-N` 规则同形。
 */
export function defaultProviderName(presetId: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames);
  if (!taken.has(presetId)) return presetId;
  let n = 1;
  while (taken.has(`${presetId}-${n}`)) n += 1;
  return `${presetId}-${n}`;
}