import { NextRequest, NextResponse } from "next/server";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { convertToPiModels, createDiscoveryBudget, discoveryAddressBlockReason, enrichModelsWithRemoteMetadata, fetchModelsFromBaseUrl, isSupportedBaseUrl, normalizeBaseUrl } from "@/lib/model-discovery";
import { apiErrorResponse } from "@/lib/api-error";
import { resolveConfigValue } from "@/lib/model-config-value";
import { storedProviderSecrets } from "@/lib/models-config-secrets";
import { isPlainRecord, parseModelsJsonContent } from "@/lib/models-config-json";

export const dynamic = "force-dynamic";

/**
 * 读真实的 `~/.pi/agent/models.json`（与 `app/api/models-config/route.ts` 的
 * `readModelsJson()` 同源；读不出来一律按空配置处理 —— discover 只需尽力而为）。
 */
function readModelsJsonFile(): Record<string, unknown> {
  try {
    const path = join(getAgentDir(), "models.json");
    if (!existsSync(path)) return { providers: {} };
    // 与 `GET /api/models-config` 同一个口径（BOM / `//` 注释 / 尾逗号），否则一份 pi 能读的
    // 文件在这里会读成「磁盘上没有凭据」→ 测试 / 探测恒定 401。见 `lib/models-config-json.ts`。
    const parsed = parseModelsJsonContent(readFileSync(path, "utf8"));
    return parsed.ok && isPlainRecord(parsed.data) ? parsed.data : { providers: {} };
  } catch {
    return { providers: {} };
  }
}

/** 会被 Bearer key 顶掉的「认证类」头名（小写）。 */
const AUTH_HEADER_NAMES = new Set(["authorization", "x-api-key", "api-key"]);

/**
 * 剔除磁盘上的认证类 header（`authorization` / `x-api-key` / `api-key`，大小写不敏感）。
 *
 * 只在「用户显式输入了新 apiKey」时用：否则 `buildDiscoveryHeaders()` 的
 * 「同名 header 覆盖 Bearer」规则会让磁盘上的旧凭据静默顶掉新 key。
 * 对 `x-api-key` 认证的 provider（Anthropic 形态）同样成立 —— 新 key 以 Bearer 发出，
 * 旧 `x-api-key` 继续存在只会让上游按旧值鉴权。
 * 租户头 / 追踪头等非认证 header 照旧保留。
 */
function withoutAuthHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (AUTH_HEADER_NAMES.has(name.toLowerCase())) continue;
    kept[name] = value;
  }
  return kept;
}

/**
 * 把磁盘上的 header 值解析成字面量（`$ENV_VAR` / `!shell-command` → 明文）。
 *
 * 解析不出来的条目（变量未设置、命令失败/超时/输出过大）**直接丢弃**：
 * 发一个空值或一个 `!cmd` 原文出去只会让上游 401，比不发更难排查。
 * 解析结果是凭据，调用方绝不能回显或记录。
 */
function resolveHeaderValues(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const resolved: Record<string, string> = {};
  for (const [name, raw] of Object.entries(headers)) {
    const value = resolveConfigValue(raw);
    if (value === undefined) continue;
    resolved[name] = value;
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      baseUrl?: unknown;
      apiKey?: unknown;
      provider?: unknown;
      enrich?: unknown;
    };

    const baseUrl = typeof body.baseUrl === "string" ? normalizeBaseUrl(body.baseUrl) : "";
    const requestedKey = typeof body.apiKey === "string" ? body.apiKey : "";
    const provider = typeof body.provider === "string" ? body.provider.trim() : "";
    if (!baseUrl) {
      return NextResponse.json({ ok: false, error: "Base URL is required" }, { status: 400 });
    }
    // Loopback/private hosts stay allowed (local Ollama/LM Studio); only the
    // scheme is restricted to http/https.
    if (!isSupportedBaseUrl(baseUrl)) {
      return NextResponse.json({ ok: false, error: "Base URL must be an http:// or https:// URL" }, { status: 400 });
    }
    // Literal link-local / cloud-metadata addresses are refused; hostnames are not resolved.
    const blockedAddress = discoveryAddressBlockReason(baseUrl);
    if (blockedAddress) {
      return NextResponse.json({ ok: false, error: `Endpoint address is not allowed: ${blockedAddress}` }, { status: 400 });
    }

    const budget = createDiscoveryBudget();
    // 服务端回填凭据：编辑器手里那份是 `GET /api/models-config` 脱敏过的（`apiKey` 和每个
    // header 的值都是 `""`），所以一律从**真实**的 models.json 按 provider 名读回。
    // 优先级：**显式输入 > 磁盘 headers > 磁盘 apiKey**。
    // - `apiKey`：请求体非空就用它（用户刚在弹框里输入的新 key）；
    // - `headers`：浏览器永远拿不到明文，也没有输入框，整组用磁盘上的原值 ——
    //   只靠 header 认证的 provider（`Authorization: Bearer …` / `x-api-key` …）就靠这一项避免 401。
    //   但请求体给了新 key 时，磁盘上的 `authorization` 必须剔除：`buildDiscoveryHeaders()`
    //   的规则是「同名 header 覆盖 Bearer」，不剔就等于用旧 key 静默顶掉用户刚输入的那个。
    // 磁盘值可能是 `$ENV_VAR` / `!shell-command` 三种写法，而本路由是裸 `fetch`（不走 SDK 的
    // 配置解析）→ 一律先过 `resolveConfigValue()`；解析不出来的条目直接丢弃（发原文出去只会 401）。
    // 请求体里用户刚输入的 key 是**字面量**：不解析，也不会因为写了个 `!` 就执行命令。
    // 读回/解析出的值只用于本次探测，绝不写进响应或日志。
    const hasRequestedKey = requestedKey.trim().length > 0;
    const stored = provider ? storedProviderSecrets(readModelsJsonFile(), provider) : {};
    const storedKey = hasRequestedKey ? undefined : resolveConfigValue(stored.apiKey ?? "");
    const apiKey = hasRequestedKey ? requestedKey : storedKey ?? "";
    const resolvedHeaders = resolveHeaderValues(stored.headers);
    const discoveryHeaders = hasRequestedKey
      ? withoutAuthHeaders(resolvedHeaders)
      : resolvedHeaders;
    const discoveryOptions = { headers: discoveryHeaders };
    const fetched = await fetchModelsFromBaseUrl(baseUrl, apiKey, budget, discoveryOptions);
    const enriched = body.enrich === false
      ? fetched.models
      : await enrichModelsWithRemoteMetadata(baseUrl, apiKey, fetched.models, budget, discoveryOptions);
    const piModels = convertToPiModels(enriched, false, provider || undefined);

    return NextResponse.json({
      ok: true,
      endpoint: fetched.endpoint,
      baseUrl,
      models: enriched,
      piModels,
    });
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/models-config/discover", status: 500 });
  }
}
