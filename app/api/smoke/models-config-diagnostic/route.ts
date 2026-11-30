import { NextResponse } from "next/server";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { invalidateModelsCache } from "@/lib/models-cache";
import { GET as modelsGET } from "../../models/route";

export const dynamic = "force-dynamic";

/**
 * 读路径探针：磁盘上非法的 models.json 必须让用户看得见原因（`docs/tech-debt.md` §50）。
 *
 * `lib/models-config-diagnostic.test.mjs` 只证明分类函数认得 SDK 的文案。它不能证明
 * `/api/models` 真的去问了 `modelRuntime.getError()` —— 去掉那一行，单测全绿，而
 * composer 的模型菜单照旧空掉且一句解释都没有。pi 在这种文件上**不抛错**，所以
 * 「只在 PUT 上测校验」永远看不到这个缺口。
 *
 * 探针临时把 `PI_CODING_AGENT_DIR` 指向一个一次性目录（`getAgentDir()` 每次调用都读 env），
 * 结束后恢复并清缓存。只在 `ANNOVIBE_ENABLE_SMOKE=1` 下存在。
 */
const PROBE_TIMEOUT_MS = 20_000;

const INVALID_SCHEMA = {
  providers: {
    deepseek: {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-probe",
      api: "openai-completions",
      models: [{ id: "deepseek-chat", name: "DeepSeek", contextWindow: "32000", maxTokens: 4096 }],
    },
  },
};

const UNUSABLE_PROVIDER = { providers: { solo: { name: "Solo" } } };

const VALID = {
  providers: {
    deepseek: {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-probe",
      api: "openai-completions",
      models: [{ id: "deepseek-chat", name: "DeepSeek", contextWindow: 32000, maxTokens: 4096 }],
    },
  },
};

export async function GET() {
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const dir = mkdtempSync(join(tmpdir(), "annovibe-models-diag-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;

  const scenario = async () => {
    process.env.PI_CODING_AGENT_DIR = dir;
    const load = async (config: unknown) => {
      writeFileSync(join(dir, "models.json"), JSON.stringify(config), "utf8");
      invalidateModelsCache();
      const res = await modelsGET(new Request("http://localhost/api/models?refresh=1"));
      const text = await res.text();
      return { status: res.status, text, body: JSON.parse(text) as Record<string, unknown> };
    };

    const invalid = await load(INVALID_SCHEMA);
    const provider = await load(UNUSABLE_PROVIDER);
    const valid = await load(VALID);

    const invalidHasError = typeof invalid.body.modelError === "string" && invalid.body.modelError.length > 0;
    // 总失败响应不得带 `modelList`：客户端会拿空数组覆盖上一份好列表。
    const invalidOmitsList = !("modelList" in invalid.body);
    const providerHasError = typeof provider.body.modelError === "string" && provider.body.modelError.length > 0;
    const validList = Array.isArray(valid.body.modelList) ? valid.body.modelList : [];
    const validNoError = valid.body.modelError === undefined && validList.length > 0;
    const noPathLeak = ![invalid.text, provider.text, valid.text].some((text) => text.includes(dir));

    return {
      passed: invalidHasError && invalidOmitsList && providerHasError && validNoError && noPathLeak,
      invalidHasError,
      invalidOmitsList,
      providerHasError,
      validNoError,
      noPathLeak,
      invalidError: invalid.body.modelError ?? null,
      providerError: provider.body.modelError ?? null,
      validModelCount: validList.length,
    };
  };

  const TIMED_OUT = { __timedOut: true } as const;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    const outcome = await Promise.race([
      scenario(),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timeoutTimer = setTimeout(() => resolve(TIMED_OUT), PROBE_TIMEOUT_MS);
      }),
    ]);
    if ("__timedOut" in outcome) {
      return NextResponse.json({ passed: false, error: "timeout" }, { status: 500 });
    }
    return NextResponse.json(outcome, { status: outcome.passed ? 200 : 500 });
  } catch (error) {
    return NextResponse.json(
      { passed: false, error: "threw", message: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    invalidateModelsCache();
    rmSync(dir, { recursive: true, force: true });
  }
}