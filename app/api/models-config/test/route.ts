import { NextResponse } from "next/server";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { completeSimple, type AssistantMessage } from "@earendil-works/pi-ai/compat";
import { ModelRuntime, getAgentDir } from "@earendil-works/pi-coding-agent";
import { apiErrorResponse } from "@/lib/api-error";
import { errorDetail } from "@/lib/api-error-message";
import { classifyModelTestError, classifyModelTestLoadError, modelTestErrorInfo } from "@/lib/model-test-error";
import { isSecretConfigured, storedModelSecrets, storedProviderSecrets } from "@/lib/models-config-secrets";
import { readModelsJsonBestEffort } from "@/lib/models-config-write";

export const dynamic = "force-dynamic";

const TEST_TIMEOUT_MS = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读真实的 `~/.pi/agent/models.json`：共用 `readModelsJsonBestEffort()`（口径唯一真源）。
 * 读不出来一律按空配置 —— 这里不做判断，只是把磁盘上的凭据回填进本次测试。
 */
function readModelsJsonFile(): Record<string, unknown> {
  try {
    return readModelsJsonBestEffort(join(getAgentDir(), "models.json"));
  } catch {
    return { providers: {} };
  }
}

/**
 * 服务端回填凭据（`mergedHeaders` / `withStoredSecrets` 的存在理由）。
 *
 * 编辑器发来的 provider / model 是 `GET /api/models-config` 脱敏过的（`apiKey` 是 `""`、
 * `headers` 的值也是 `""` 或被前端剥掉）。`ModelRuntime.getAuth()` 只认 models.json 的
 * 内联 `apiKey` / `headers` 或凭据库，所以凭据只存在 models.json 里的 provider 在脱敏后
 * 等于“没有 key”，测试按钮会恒定报 `No API key found`。浏览器侧必须永远拿不到明文，
 * 只能在这里从磁盘读回、只用于本次临时 models.json 与请求，绝不写进响应。
 *
 * 请求头合并：请求体里非空的值优先（用户刚手动改过），空值/缺省用磁盘原值。
 */
function mergedHeaders(
  incoming: unknown,
  stored: Record<string, string> | undefined,
): Record<string, string> {
  const incomingHeaders = isRecord(incoming) ? incoming : {};
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(incomingHeaders)) {
    if (isSecretConfigured(value)) merged[key] = (value as string).trim();
    else if (stored?.[key]) merged[key] = stored[key];
  }
  for (const [key, value] of Object.entries(stored ?? {})) {
    if (!(key in incomingHeaders)) merged[key] = value;
  }
  return merged;
}

/**
 * 按名称合并大小写不敏感的 header（后写的胜）：model 级 header 叠在 provider 级之上时用。
 * 仅当确实需要一棵合并树时才用（完整请求头只用来判断「有没有可凭的 header」）。
 */
function mergeHeaderMaps(...maps: Array<Record<string, string> | undefined>): Record<string, string> {
  const byLowerName = new Map<string, { name: string; value: string }>();
  for (const map of maps) {
    for (const [name, value] of Object.entries(map ?? {})) {
      byLowerName.set(name.toLowerCase(), { name, value });
    }
  }
  const out: Record<string, string> = {};
  for (const entry of byLowerName.values()) out[entry.name] = entry.value;
  return out;
}

interface StoredSecrets {
  apiKey?: string;
  headers?: Record<string, string>;
}

/** 请求头里有没有可当凭据的值（至少一个非空白值）。 */
function hasHeaderCredentials(headers: Record<string, string> | undefined): boolean {
  return Object.values(headers ?? {}).some((value) => isSecretConfigured(value));
}

/** SDK 解析出来的 headers 可能带 `null` 值（表示删掉某个头），这里收敛成字符串表。 */
function headerRecord(
  headers: Record<string, string | null | undefined> | undefined,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (typeof value === "string" && value.trim()) out[name] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 把磁盘上的凭据补回临时 models.json 用的 provider / model 条目。
 *
 * `headers` 两边都要合：provider 级与 **model 级**（`models[].headers`）是两个独立位置，
 * 只补 provider 级的话，只靠 model 级 header 认证的模型仍然会 401。
 */
function withStoredSecrets(
  provider: Record<string, unknown>,
  model: Record<string, unknown>,
  stored: StoredSecrets,
  storedModel: StoredSecrets,
): { provider: Record<string, unknown>; model: Record<string, unknown>; headers: Record<string, string> } {
  const nextProvider: Record<string, unknown> = { ...provider };
  if (!isSecretConfigured(provider.apiKey) && stored.apiKey) {
    nextProvider.apiKey = stored.apiKey;
  }
  const providerHeaders = mergedHeaders(provider.headers, stored.headers);
  if (Object.keys(providerHeaders).length > 0) nextProvider.headers = providerHeaders;
  else delete nextProvider.headers;

  const nextModel: Record<string, unknown> = { ...model };
  const modelHeaders = mergedHeaders(model.headers, storedModel.headers);
  if (Object.keys(modelHeaders).length > 0) nextModel.headers = modelHeaders;
  else delete nextModel.headers;

  // 模型条目的 headers 会叠在 provider 级之上；`ModelRuntime.getAuth()` 对
  // 「只有 headers、没有 apiKey」的 provider 返回 `undefined`，那时用这份当请求头。
  return {
    provider: nextProvider,
    model: nextModel,
    headers: mergeHeaderMaps(providerHeaders, modelHeaders),
  };
}

function getAssistantText(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

export async function POST(req: Request) {
  let tempDir: string | undefined;

  try {
    const body = await req.json() as { providerName?: unknown; provider?: unknown; model?: unknown };
    const providerName = typeof body.providerName === "string" ? body.providerName.trim() : "";
    if (!providerName) return NextResponse.json({ ok: false, error: "providerName is required" }, { status: 400 });
    if (!isRecord(body.provider)) return NextResponse.json({ ok: false, error: "provider is required" }, { status: 400 });
    if (!isRecord(body.model)) return NextResponse.json({ ok: false, error: "model is required" }, { status: 400 });

    const modelId = typeof body.model.id === "string" ? body.model.id.trim() : "";
    if (!modelId) return NextResponse.json({ ok: false, error: "Model ID is required" }, { status: 400 });

    // 按 providerName + modelId 从**真实** models.json 补回 `apiKey` / `headers`
    // （仅请求体里为空时生效；provider 级与 model 级两处 headers 都会合）。
    // 浏览器永远看不到这些值：它们只进临时 models.json 与本次探测请求。
    const diskConfig = readModelsJsonFile();
    const stored = storedProviderSecrets(diskConfig, providerName);
    const storedModel = storedModelSecrets(diskConfig, providerName, modelId);
    const prepared = withStoredSecrets(body.provider, body.model, stored, storedModel);

    tempDir = mkdtempSync(join(tmpdir(), "annovibe-model-test-"));
    const modelsPath = join(tempDir, "models.json");
    writeFileSync(modelsPath, JSON.stringify({
      providers: {
        [providerName]: {
          ...prepared.provider,
          models: [{ ...prepared.model, id: modelId }],
        },
      },
    }, null, 2), "utf8");

    const modelRuntime = await ModelRuntime.create({ modelsPath });
    const loadError = modelRuntime.getError();
    if (loadError) {
      // loadError 单独分类：schema 错误不喂 probe 分类器（`Invalid models.json
      // schema: …apiKey…` 会被误判成 auth），纯瞬态 availability 错误不说成配置非法。
      const info = classifyModelTestLoadError(loadError);
      return NextResponse.json({ ok: false, error: info.message, code: info.code, ...(info.actionHint ? { actionHint: info.actionHint } : {}) });
    }

    const model = modelRuntime.getModel(providerName, modelId);
    if (!model) {
      const info = modelTestErrorInfo("model-not-found");
      return NextResponse.json({ ok: false, error: info.message, code: info.code, actionHint: info.actionHint });
    }

    const auth = await modelRuntime.getAuth(model);
    // header-only provider（只配 `headers`、不配 `apiKey`）在 SDK 眼里是“未配置”，
    // `getAuth()` 连 `undefined` 都直接返回（已实测）。但那一份 header 就写在临时
    // models.json 里，openai-completions / anthropic-messages 都接受 `authorization` /
    // `x-api-key` 头当请求鉴权，所以这里不能提前报“没有 key”。
    const authApiKey = auth?.auth.apiKey;
    const requestHeaders = headerRecord(auth?.auth.headers)
      ?? (hasHeaderCredentials(prepared.headers) ? prepared.headers : undefined);
    if (!authApiKey && !requestHeaders) {
      const info = modelTestErrorInfo("no-credentials");
      return NextResponse.json({ ok: false, error: info.message, code: info.code, actionHint: info.actionHint });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    let status: number | undefined;
    const startedAt = Date.now();

    try {
      const message = await completeSimple(model, {
        messages: [{
          role: "user",
          content: "Reply with OK only.",
          timestamp: Date.now(),
        }],
      }, {
        ...(authApiKey ? { apiKey: authApiKey } : {}),
        ...(requestHeaders ? { headers: requestHeaders } : {}),
        ...(auth?.env ? { env: auth.env } : {}),
        maxTokens: 16,
        timeoutMs: TEST_TIMEOUT_MS,
        maxRetries: 0,
        cacheRetention: "none",
        signal: controller.signal,
        onResponse: (response) => { status = response.status; },
      });

      const latencyMs = Date.now() - startedAt;
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        const rawError = message.errorMessage ?? (controller.signal.aborted ? "Test timed out" : "Model returned an error");
        const info = classifyModelTestError(rawError, status);
        return NextResponse.json({
          ok: false,
          error: info.message,
          code: info.code,
          ...(info.actionHint ? { actionHint: info.actionHint } : {}),
          latencyMs,
          status,
        });
      }

      return NextResponse.json({
        ok: true,
        latencyMs,
        status,
        responseText: getAssistantText(message).slice(0, 300),
      });
    } catch (error) {
      // 部分 provider 在拿不到 apiKey 且 headers 里没有 `authorization` / `x-api-key`
      // 时会**同步抛错**（`No API key for provider: …`）。这是被测配置的问题，
      // 不是服务端故障，所以与 `stopReason: error` 同一口径回 `ok: false`，不下发 500。
      // 只记 name：undici 的非法 header 异常会把原值拼进 message，而 header 值可能是凭据。
      console.error("[models-config/test]", error instanceof Error ? error.name : typeof error);
      const info = classifyModelTestError(errorDetail(error), status);
      return NextResponse.json({
        ok: false,
        error: info.message,
        code: info.code,
        ...(info.actionHint ? { actionHint: info.actionHint } : {}),
        status,
      });
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/models-config/test", status: 500 });
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}
