export interface DiscoveredModel {
  id: string;
  name: string;
  ownedBy: string;
  contextWindow?: number;
  maxTokens?: number;
}

export interface PiModelImport {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning?: boolean;
}

const DEFAULT_CONFIGS = {
  claude: { contextWindow: 200000, maxTokens: 16000 },
  gpt: { contextWindow: 200000, maxTokens: 16000 },
  deepseek: { contextWindow: 128000, maxTokens: 8192 },
  qwen: { contextWindow: 128000, maxTokens: 8192 },
  llama: { contextWindow: 8192, maxTokens: 4096 },
  default: { contextWindow: 200000, maxTokens: 16000 },
};

const CONTEXT_WINDOW_KEYS = [
  "contextWindow",
  "context_window",
  "context_length",
  "contextLength",
  "max_context_length",
  "maxContextLength",
  "max_model_len",
  "model_max_length",
  "input_token_limit",
  "max_input_tokens",
  "maxInputTokens",
  "num_ctx",
  "n_ctx",
];

const MAX_TOKENS_KEYS = [
  "maxTokens",
  "max_tokens",
  "max_output_tokens",
  "maxOutputTokens",
  "max_completion_tokens",
  "maxCompletionTokens",
  "output_token_limit",
  "completion_token_limit",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unique(items: string[]): string[] {
  return Array.from(new Set(items));
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function getModelListEndpoints(baseUrl: string): string[] {
  const normalized = normalizeBaseUrl(baseUrl);
  return unique([
    `${normalized}/v1/models`,
    `${normalized}/models`,
    `${normalized}/api/models`,
    `${normalized}/api/tags`,
  ]);
}

function buildHeaders(apiKey: string): HeadersInit {
  return apiKey.trim() ? { authorization: `Bearer ${apiKey.trim()}` } : {};
}

export async function fetchModelsFromBaseUrl(baseUrl: string, apiKey = ""): Promise<{ endpoint: string; models: DiscoveredModel[] }> {
  const headers = buildHeaders(apiKey);
  const errors: string[] = [];

  for (const endpoint of getModelListEndpoints(baseUrl)) {
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 200) {
        const payload = await response.json() as unknown;
        return { endpoint, models: parseModelList(payload) };
      }
      if (response.status !== 404) {
        errors.push(`${endpoint}: HTTP ${response.status}`);
      }
    } catch (error) {
      errors.push(`${endpoint}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  throw new Error(errors.length ? errors.join("; ") : "Could not connect to any model endpoint");
}

export function parseModelList(payload: unknown): DiscoveredModel[] {
  const modelsData = getModelsData(payload);
  const models: DiscoveredModel[] = [];

  for (const item of modelsData) {
    if (typeof item === "string") {
      models.push({ id: item, name: item, ownedBy: "unknown" });
      continue;
    }

    if (!isRecord(item)) continue;

    const id = getStringField(item, ["id", "model_id", "name", "model"]);
    if (!id) continue;

    const limits = extractModelLimits(item);
    models.push({
      id,
      name: getStringField(item, ["name"]) ?? id,
      ownedBy: getStringField(item, ["owned_by", "ownedBy"]) ?? "unknown",
      ...limits,
    });
  }

  return models;
}

export async function enrichModelsWithRemoteMetadata(baseUrl: string, apiKey: string, models: DiscoveredModel[]): Promise<DiscoveredModel[]> {
  const enriched = models.map((model) => ({ ...model }));
  const needDetail = enriched.filter((model) => model.contextWindow === undefined || model.maxTokens === undefined);
  if (needDetail.length === 0) return enriched;

  for (const model of needDetail) {
    const detail = await fetchModelDetail(baseUrl, apiKey, model.id);
    if (!detail) continue;
    const limits = extractModelLimits(detail);
    model.contextWindow ??= limits.contextWindow;
    model.maxTokens ??= limits.maxTokens;
  }

  return enriched;
}

async function fetchModelDetail(baseUrl: string, apiKey: string, modelId: string): Promise<Record<string, unknown> | undefined> {
  const headers = buildHeaders(apiKey);
  const normalized = normalizeBaseUrl(baseUrl);
  const encodedModelId = encodeURIComponent(modelId);
  const getEndpoints = unique([
    `${normalized}/v1/models/${encodedModelId}`,
    `${normalized}/models/${encodedModelId}`,
    `${normalized}/api/models/${encodedModelId}`,
  ]);

  for (const endpoint of getEndpoints) {
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 200) {
        const data = await response.json() as unknown;
        if (isRecord(data)) return data;
      }
    } catch {
      // Try the next detail endpoint.
    }
  }

  try {
    const response = await fetch(`${normalized}/api/show`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: modelId }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 200) {
      const data = await response.json() as unknown;
      if (isRecord(data)) return data;
    }
  } catch {
    // Ollama detail endpoint is optional.
  }

  return undefined;
}

export function convertToPiModels(models: DiscoveredModel[], includeProviderPrefix = false, provider?: string): PiModelImport[] {
  return models.map((model) => {
    const fallback = estimateModelParams(model.id);
    return {
      id: includeProviderPrefix && provider ? `${provider}/${model.id}` : model.id,
      name: model.name ?? model.id,
      contextWindow: model.contextWindow ?? fallback.contextWindow,
      maxTokens: model.maxTokens ?? fallback.maxTokens,
      ...(fallback.reasoning ? { reasoning: true } : {}),
    };
  });
}

function getModelsData(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) throw new Error("Could not parse model response format");
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.models)) return payload.models;
  throw new Error("Could not parse model response format");
}

function extractModelLimits(modelData: unknown): { contextWindow?: number; maxTokens?: number } {
  const contextWindow = findNumericField(modelData, CONTEXT_WINDOW_KEYS);
  const maxTokens = findNumericField(modelData, MAX_TOKENS_KEYS);
  return {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
  };
}

function estimateModelParams(modelId: string): { contextWindow: number; maxTokens: number; reasoning?: boolean } {
  const lower = modelId.toLowerCase();

  if (lower.includes("claude")) {
    return {
      ...DEFAULT_CONFIGS.claude,
      ...((lower.includes("thinking") || lower.includes("reasoning")) ? { reasoning: true } : {}),
    };
  }
  if (lower.includes("gpt")) return { ...DEFAULT_CONFIGS.gpt };
  if (lower.includes("deepseek")) return { ...DEFAULT_CONFIGS.deepseek };
  if (lower.includes("qwen")) return { ...DEFAULT_CONFIGS.qwen };
  if (lower.includes("llama")) return { ...DEFAULT_CONFIGS.llama };

  return { ...DEFAULT_CONFIGS.default };
}

function findNumericField(data: unknown, keys: string[]): number | undefined {
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = findNumericField(item, keys);
      if (found) return found;
    }
    return undefined;
  }

  if (!isRecord(data)) return undefined;

  for (const expectedKey of keys) {
    for (const [actualKey, value] of Object.entries(data)) {
      if (keyMatches(actualKey, expectedKey)) {
        const parsed = parseTokenLimit(value);
        if (parsed) return parsed;
      }
    }
  }

  for (const value of Object.values(data)) {
    const found = findNumericField(value, keys);
    if (found) return found;
  }

  return undefined;
}

function parseTokenLimit(value: unknown): number | undefined {
  if (typeof value === "boolean") return undefined;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value !== "string") return undefined;

  const text = value.trim().toLowerCase().replace(/[, _]/g, "");
  const match = /^(\d+(?:\.\d+)?)([km])?$/.exec(text);
  if (!match) return undefined;

  let number = Number.parseFloat(match[1]);
  if (match[2] === "k") number *= 1000;
  if (match[2] === "m") number *= 1000000;
  return number > 0 ? Math.trunc(number) : undefined;
}

function keyMatches(actualKey: string, expectedKey: string): boolean {
  const actual = normalizeKey(actualKey);
  const expected = normalizeKey(expectedKey);
  return actual === expected || actual.endsWith(`.${expected}`);
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9.]/g, "");
}

function getStringField(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}
