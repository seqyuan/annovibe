import { NextResponse } from "next/server";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { completeSimple, type AssistantMessage } from "@earendil-works/pi-ai/compat";
import { ModelRuntime, getAgentDir } from "@earendil-works/pi-coding-agent";
import { apiErrorResponse } from "@/lib/api-error";
import { publicModelTestError } from "@/lib/api-error-message";
import { isSecretConfigured, storedProviderSecrets } from "@/lib/models-config-secrets";

export const dynamic = "force-dynamic";

const TEST_TIMEOUT_MS = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读真实的 `~/.pi/agent/models.json`（与 `app/api/models-config/route.ts` 的
 * `readModelsJson()` 同源；这里只需要内容，读不出来一律按空配置处理）。
 */
function readModelsJsonFile(): Record<string, unknown> {
  try {
    const path = join(getAgentDir(), "models.json");
    if (!existsSync(path)) return { providers: {} };
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return { providers: {} };
  }
}

/**
 * 服务端回填凭据：编辑器发来的 provider 是 `GET /api/models-config` 脱敏过的
 * （`apiKey` 是 `""`、`headers` 的值也是 `""`）。
 *
 * 为什么必须由服务端读：`ModelRuntime.getAuth()` 只认 models.json 的内联 `apiKey` /
 * `headers` 或凭据库。凭据只存在于 models.json 里的 provider（自建网关 / zenmux 这类
 * 自定义 OpenAI 兼容端点的常见形态）在脱敏后就等于“没有 key”，测试按钮会恒定报
 * `No API key found`。浏览器侧必须永远拿不到明文，所以只能在这里从磁盘读回、
 * 只用于本次临时 models.json 与探测请求，绝不写进响应。
 */
function withStoredSecrets(
  provider: Record<string, unknown>,
  stored: { apiKey?: string; headers?: Record<string, string> },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...provider };

  if (!isSecretConfigured(provider.apiKey) && stored.apiKey) {
    next.apiKey = stored.apiKey;
  }

  // headers 逐 key 合并：请求体里非空的值优先（用户刚手动改过），空值/缺省用磁盘原值。
  const incomingHeaders = isRecord(provider.headers) ? provider.headers : {};
  const mergedHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(incomingHeaders)) {
    if (isSecretConfigured(value)) mergedHeaders[key] = (value as string).trim();
    else if (stored.headers?.[key]) mergedHeaders[key] = stored.headers[key];
  }
  for (const [key, value] of Object.entries(stored.headers ?? {})) {
    if (!(key in incomingHeaders)) mergedHeaders[key] = value;
  }
  if (Object.keys(mergedHeaders).length > 0) next.headers = mergedHeaders;
  else delete next.headers;

  return next;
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

    // 按 providerName 从**真实** models.json 补回 `apiKey` / `headers`（仅请求体里为空时生效）。
    // 浏览器永远看不到这些值：它们只进临时 models.json 与本次探测请求。
    const stored = storedProviderSecrets(readModelsJsonFile(), providerName);
    const provider = withStoredSecrets(body.provider, stored);

    tempDir = mkdtempSync(join(tmpdir(), "annovibe-model-test-"));
    const modelsPath = join(tempDir, "models.json");
    writeFileSync(modelsPath, JSON.stringify({
      providers: {
        [providerName]: {
          ...provider,
          models: [{ ...body.model, id: modelId }],
        },
      },
    }, null, 2), "utf8");

    const modelRuntime = await ModelRuntime.create({ modelsPath });
    const loadError = modelRuntime.getError();
    if (loadError) {
      return NextResponse.json({ ok: false, error: publicModelTestError(loadError) });
    }

    const model = modelRuntime.getModel(providerName, modelId);
    if (!model) return NextResponse.json({ ok: false, error: `Model not found: ${providerName}/${modelId}` });

    const auth = await modelRuntime.getAuth(model);
    if (!auth) return NextResponse.json({ ok: false, error: `No API key found for "${providerName}"` });
    if (!auth.auth.apiKey) return NextResponse.json({ ok: false, error: `No API key found for "${providerName}"` });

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
        apiKey: auth.auth.apiKey,
        ...(auth.auth.headers ? { headers: auth.auth.headers } : {}),
        ...(auth.env ? { env: auth.env } : {}),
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
        return NextResponse.json({
          ok: false,
          error: publicModelTestError(rawError),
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
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    return apiErrorResponse(error, { context: "POST /api/models-config/test", status: 500 });
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}
