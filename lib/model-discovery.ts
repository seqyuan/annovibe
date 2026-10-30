import { isIP } from "node:net";

export interface DiscoveredModel {
  id: string;
  name: string;
  ownedBy: string;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
}

export interface PiModelImport {
  id: string;
  name: string;
  input?: string[];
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

/** Only plain HTTP(S) base URLs are supported (file:/data:/etc. are not). */
export function isSupportedBaseUrl(baseUrl: string): boolean {
  try {
    const { protocol } = new URL(normalizeBaseUrl(baseUrl));
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function isHttpUrl(parsed: URL): boolean {
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

const BLOCKED_IPV4_EXACT = new Set(["0.0.0.0", "100.100.100.200"]);

function blockedIpv4Reason(address: string): string | null {
  if (BLOCKED_IPV4_EXACT.has(address)) {
    return address === "0.0.0.0" ? "unspecified address" : "cloud metadata address";
  }
  const octets = address.split(".").map((part) => Number(part));
  // 169.254.0.0/16 covers 169.254.169.254 (instance metadata).
  if (octets.length === 4 && octets[0] === 169 && octets[1] === 254) return "link-local address";
  return null;
}

/** Expand an IPv6 literal (no brackets, no zone) into eight 16-bit groups. */
function ipv6Groups(address: string): number[] | null {
  const halves = address.split("%")[0].split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const groups: number[] = [];
    for (const group of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };

  const head = parseSide(halves[0]);
  const tail = parseSide(halves[1] ?? "");
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;

  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function blockedIpv6Reason(address: string): string | null {
  const groups = ipv6Groups(address);
  if (!groups) return null;
  if (groups.every((group) => group === 0)) return "unspecified address";
  if ((groups[0] & 0xffc0) === 0xfe80) return "link-local address"; // fe80::/10
  if (groups[0] === 0xfd00 && groups[1] === 0x0ec2 && groups.slice(2, 7).every((group) => group === 0) && groups[7] === 0x254) {
    return "cloud metadata address"; // fd00:ec2::254
  }
  // ::ffff:a.b.c.d (IPv4-mapped) and ::a.b.c.d (IPv4-compatible) carry an IPv4 target.
  const carriesIpv4 = groups.slice(0, 5).every((group) => group === 0) && (groups[5] === 0xffff || groups[5] === 0);
  if (carriesIpv4) {
    const embedded = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
    const reason = blockedIpv4Reason(embedded);
    if (reason) return reason;
  }
  return null;
}

/**
 * Reject link-local / cloud-metadata literals. Hostnames are never resolved, so
 * loopback, RFC1918, CGNAT (100.64/10) and ULA targets stay allowed for local servers.
 */
export function discoveryAddressBlockReason(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "invalid URL";
  }
  if (!isHttpUrl(parsed)) return "unsupported URL scheme";

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  if (family === 4) return blockedIpv4Reason(host);
  if (family === 6) return blockedIpv6Reason(host);
  return null;
}

function effectivePort(parsed: URL): string {
  if (parsed.port) return parsed.port;
  return parsed.protocol === "https:" ? "443" : "80";
}

/** One redirect is followed at most, and only for same-host http(s) upgrades of a GET. */
export function isFollowableDiscoveryRedirect(fromUrl: string, toUrl: string): boolean {
  let from: URL;
  let to: URL;
  try {
    from = new URL(fromUrl);
    to = new URL(toUrl);
  } catch {
    return false;
  }
  if (!isHttpUrl(from) || !isHttpUrl(to)) return false;
  if (from.protocol === "https:" && to.protocol === "http:") return false; // never downgrade
  if (from.hostname !== to.hostname) return false;
  if (from.protocol === to.protocol) {
    if (effectivePort(from) !== effectivePort(to)) return false;
  } else if (from.port !== to.port) {
    // http→https upgrade keeps the explicit port (usually none on both sides).
    return false;
  }
  return discoveryAddressBlockReason(to.href) === null;
}

const ENDPOINT_TIMEOUT_MS = 30000;
const DETAIL_TIMEOUT_MS = 15000;
/** Upper bound for one model-list response body. */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Upper bound for the whole discovery (4 list endpoints + per-model details). */
export const DISCOVERY_TOTAL_BUDGET_MS = 45000;

/** Shared deadline so a slow/hostile endpoint cannot stretch the request. */
export interface DiscoveryBudget {
  deadline: number;
}

export function createDiscoveryBudget(totalMs: number = DISCOVERY_TOTAL_BUDGET_MS): DiscoveryBudget {
  return { deadline: Date.now() + totalMs };
}

/** Per-request timeout clamped to the remaining budget (<= 0 means exhausted). */
function requestTimeoutMs(budget: DiscoveryBudget | undefined, perRequestMs: number): number {
  if (!budget) return perRequestMs;
  return Math.min(perRequestMs, budget.deadline - Date.now());
}

/** Read a JSON response, refusing bodies larger than MAX_RESPONSE_BYTES. */
async function readJsonCapped(response: Response): Promise<unknown> {
  const tooLarge = () => new Error(`Response body exceeds ${MAX_RESPONSE_BYTES} bytes`);
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw tooLarge();
  if (!response.body) return response.json() as Promise<unknown>;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged)) as unknown;
}

const FOLLOW_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * fetch() with manual redirects so a public endpoint cannot 302 into an internal host:
 * a GET follows at most one same-host redirect, inside the remaining budget.
 */
async function fetchDiscovery(url: string, init: RequestInit, perRequestMs: number, budget?: DiscoveryBudget): Promise<Response> {
  const timeoutMs = requestTimeoutMs(budget, perRequestMs);
  if (timeoutMs <= 0) throw new Error("discovery time budget exhausted");

  const send = (target: string, method: string, signalMs: number) => fetch(target, {
    ...init,
    method,
    redirect: "manual",
    signal: AbortSignal.timeout(signalMs),
  });

  const method = (init.method ?? "GET").toUpperCase();
  const first = await send(url, method, timeoutMs);
  const location = first.headers.get("location");
  // POST detail probes (Ollama /api/show) never follow; the caller sees the 3xx as non-200.
  if (!location || !FOLLOW_REDIRECT_STATUSES.has(first.status) || method !== "GET") return first;

  let target: string;
  try {
    target = new URL(location, url).href;
  } catch {
    return first;
  }
  if (!isFollowableDiscoveryRedirect(url, target)) return first;

  const remainingMs = requestTimeoutMs(budget, perRequestMs);
  if (remainingMs <= 0) return first;
  // Release the redirect response's socket before opening the second request.
  try { await first.body?.cancel(); } catch { /* already closed */ }
  return send(target, "GET", remainingMs);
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

export async function fetchModelsFromBaseUrl(baseUrl: string, apiKey = "", budget?: DiscoveryBudget): Promise<{ endpoint: string; models: DiscoveredModel[] }> {
  const headers = buildHeaders(apiKey);
  const errors: string[] = [];

  for (const endpoint of getModelListEndpoints(baseUrl)) {
    const timeoutMs = requestTimeoutMs(budget, ENDPOINT_TIMEOUT_MS);
    if (timeoutMs <= 0) {
      errors.push(`${endpoint}: discovery time budget exhausted`);
      break;
    }
    try {
      const response = await fetchDiscovery(endpoint, { method: "GET", headers }, ENDPOINT_TIMEOUT_MS, budget);
      if (response.status === 200) {
        const payload = await readJsonCapped(response);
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
    const input = extractInputTypes(item);
    models.push({
      id,
      name: getStringField(item, ["name"]) ?? id,
      ownedBy: getStringField(item, ["owned_by", "ownedBy"]) ?? "unknown",
      ...(input ? { input } : {}),
      ...limits,
    });
  }

  return models;
}

export async function enrichModelsWithRemoteMetadata(baseUrl: string, apiKey: string, models: DiscoveredModel[], budget?: DiscoveryBudget): Promise<DiscoveredModel[]> {
  const enriched = models.map((model) => ({ ...model }));
  const needDetail = enriched.filter((model) => model.contextWindow === undefined || model.maxTokens === undefined);
  if (needDetail.length === 0) return enriched;

  for (const model of needDetail) {
    if (budget && requestTimeoutMs(budget, DETAIL_TIMEOUT_MS) <= 0) break;
    const detail = await fetchModelDetail(baseUrl, apiKey, model.id, budget);
    if (!detail) continue;
    const limits = extractModelLimits(detail);
    const input = extractInputTypes(detail);
    model.contextWindow ??= limits.contextWindow;
    model.maxTokens ??= limits.maxTokens;
    model.input ??= input;
  }

  return enriched;
}

async function fetchModelDetail(baseUrl: string, apiKey: string, modelId: string, budget?: DiscoveryBudget): Promise<Record<string, unknown> | undefined> {
  const headers = buildHeaders(apiKey);
  const normalized = normalizeBaseUrl(baseUrl);
  const encodedModelId = encodeURIComponent(modelId);
  const getEndpoints = unique([
    `${normalized}/v1/models/${encodedModelId}`,
    `${normalized}/models/${encodedModelId}`,
    `${normalized}/api/models/${encodedModelId}`,
  ]);

  for (const endpoint of getEndpoints) {
    const timeoutMs = requestTimeoutMs(budget, DETAIL_TIMEOUT_MS);
    if (timeoutMs <= 0) return undefined;
    try {
      const response = await fetchDiscovery(endpoint, { method: "GET", headers }, DETAIL_TIMEOUT_MS, budget);
      if (response.status === 200) {
        const data = await readJsonCapped(response);
        if (isRecord(data)) return data;
      }
    } catch {
      // Try the next detail endpoint.
    }
  }

  const showTimeoutMs = requestTimeoutMs(budget, DETAIL_TIMEOUT_MS);
  if (showTimeoutMs <= 0) return undefined;
  try {
    const response = await fetchDiscovery(`${normalized}/api/show`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: modelId }),
    }, DETAIL_TIMEOUT_MS, budget);
    if (response.status === 200) {
      const data = await readJsonCapped(response);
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
    const input = inferModelInputTypes(model);
    return {
      id: includeProviderPrefix && provider ? `${provider}/${model.id}` : model.id,
      name: model.name ?? model.id,
      ...(input ? { input } : {}),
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

export function inferModelInputTypes(model: Pick<DiscoveredModel, "id" | "name" | "ownedBy" | "input">): string[] | undefined {
  if (model.input?.includes("image")) return ["text", "image"];
  if (looksLikeImageModel(model.id, model.name, model.ownedBy)) return ["text", "image"];
  return undefined;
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

function extractInputTypes(modelData: unknown): string[] | undefined {
  if (!isRecord(modelData)) return undefined;
  if (hasImageCapability(modelData)) return ["text", "image"];
  return undefined;
}

function hasImageCapability(value: unknown): boolean {
  if (typeof value === "string") return isImageCapabilityText(value);
  if (typeof value === "boolean" || typeof value === "number" || value === null) return false;

  if (Array.isArray(value)) {
    return value.some((item) => hasImageCapability(item));
  }

  if (!isRecord(value)) return false;

  for (const [key, entry] of Object.entries(value)) {
    const normalizedKey = normalizeKey(key);
    if (typeof entry === "boolean" && entry && IMAGE_CAPABILITY_KEYS.has(normalizedKey)) return true;
    if (IMAGE_CAPABILITY_CONTAINER_KEYS.has(normalizedKey) && hasImageCapability(entry)) return true;
  }

  return false;
}

function isImageCapabilityText(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === "image" || normalized === "images" || normalized === "vision" || normalized === "visual" || normalized === "multimodal";
}

const IMAGE_CAPABILITY_KEYS = new Set(["image", "images", "vision", "visual", "multimodal"]);
const IMAGE_CAPABILITY_CONTAINER_KEYS = new Set([
  "input",
  "inputs",
  "inputmodalities",
  "modalities",
  "modality",
  "supportedmodalities",
  "capabilities",
  "features",
  "architecture",
  "details",
  "family",
]);

function looksLikeImageModel(id: string, name?: string, ownedBy?: string): boolean {
  const text = [id, name, ownedBy].filter(Boolean).join(" ").toLowerCase();
  if (!text) return false;

  const tokenized = text.replace(/[^a-z0-9]+/g, " ");
  if (/\b(?:vision|visual|multimodal|image|images|llava|pixtral|internvl|minicpmv|glm4v)\b/.test(tokenized)) {
    return true;
  }
  if (/(^|[^a-z0-9])(?:vl|v)(?:[^a-z0-9]|$)/.test(text)) return true;
  if (/\bqwen[0-9.]*\s*vl\b|\bqwen\s*vl\b/.test(tokenized)) return true;
  if (/\bgpt\s*4o\b|\bgpt\s*4\s*1\b|\bo3\b|\bo4\b/.test(tokenized)) return true;
  if (/\bgemini\b|\bclaude\s*3\b|\bclaude\s*(?:sonnet|opus|haiku)\s*4\b/.test(tokenized)) return true;
  return false;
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
