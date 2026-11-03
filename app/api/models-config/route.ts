import { NextResponse } from "next/server";
import { readFileSync, existsSync, mkdirSync } from "fs";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { invalidateModelsCache } from "@/lib/models-cache";
import { join, dirname } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { apiErrorResponse } from "@/lib/api-error";
import { sanitizeModelsConfig } from "@/lib/models-config-sanitize";
import { mergeModelsConfigSecrets, redactModelsConfigSecrets } from "@/lib/models-config-secrets";
import { validateModelsConfigFields, validateModelsConfigShape } from "@/lib/models-config-validate";
import { modelsConfigRevision } from "@/lib/models-config-revision";

export const dynamic = "force-dynamic";

/** 并发版本号走的 HTTP 头（不是 body 字段 —— 见 `docs/tech-debt.md` §15 的理由）。 */
const REVISION_HEADER = "X-Models-Config-Revision";
/** 并发冲突的稳定 code：客户端据此决定「重新载入」而不是把错误文案直接甩给用户。 */
const CONFLICT_CODE = "MODELS_CONFIG_CONFLICT";

/**
 * `models.json` 存在但解析失败时**下发给 HTTP 层的固定文案**。
 *
 * 不拼原始错误：解析异常里带文件路径与行列号，对用户没有可操作性，且属于服务端细节。
 * GET 用它提示「先修文件」，PUT 直接用 500 拒绝写盘（见 `PUT` 的注释）。
 */
const MODELS_JSON_PARSE_ERROR =
  "models.json 解析失败：当前按空配置显示，保存会被拒绝（请先修复文件语法）";

function getModelsPath(): string {
  return join(getAgentDir(), "models.json");
}

interface ModelsJsonSnapshot {
  data: Record<string, unknown>;
  /** 原始字节（`null` = 文件不存在）。revision 由它算出，避免再读一次盘。 */
  raw: string | null;
  /** 文件存在但 JSON 解析失败。GET 宽容、PUT 必须拒绝（否则会覆盖掉一份可抢救的文件）。 */
  parseError: boolean;
}

/**
 * 读磁盘上的 models.json，并区分「文件不存在」与「解析失败」。
 *
 * 两者都返回空配置，但只有 `parseError` 需要上层警惕：
 * 合并凭据时「磁盘上没有 key」和「磁盘读不出来 key」是完全不同的前提，
 * 后者直接写盘等于凭据不可恢复。
 */
function readModelsJson(): ModelsJsonSnapshot {
  const path = getModelsPath();
  if (!existsSync(path)) return { data: { providers: {} }, raw: null, parseError: false };
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { data: { providers: {} }, raw: null, parseError: true };
  }
  try {
    return { data: JSON.parse(raw) as Record<string, unknown>, raw, parseError: false };
  } catch {
    return { data: { providers: {} }, raw, parseError: true };
  }
}

/**
 * 归一化逻辑在 lib/models-config-sanitize.ts（可单测）：过滤空 id、补齐 cost 组。
 */
function writeModelsJson(data: Record<string, unknown>): void {
  const path = getModelsPath();
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify(sanitizeModelsConfig(data), null, 2));
}

/**
 * 凭据写-only：响应里 provider 的 `apiKey` 一律脱敏成 `""`，另外用
 * `apiKeyConfigured: { [provider]: boolean }` 告诉 UI「磁盘上有 key」。
 * `headers`（provider / models[] / modelOverrides[] 三处）的值与 `apiKey` 同语义
 * —— SDK 原文 “Request headers. Values resolve like apiKey.” —— 同样全部换成 `""`
 * （键与数量保留），另给两个布尔表：`headersConfigured`（provider 或其任一 model 有值）
 * 与 `headersConfiguredProvider`（只算 provider 级，provider 详情页用这个）。
 * 字面量 / `$ENV_VAR` / `!shell-command` 都按同一标准处理：命令内容同样不回显（可能内嵌 token）。
 */
export async function GET() {
  const { data, raw, parseError } = readModelsJson();
  const { config, apiKeyConfigured, headersConfigured, headersConfiguredProvider } =
    redactModelsConfigSecrets(data);
  return NextResponse.json(
    {
      ...config,
      apiKeyConfigured,
      headersConfigured,
      headersConfiguredProvider,
      // 解析失败时 GET 仍然宽容（编辑器能打开、用户能手工修），但要给 UI 一个提示位。
      ...(parseError ? { configError: MODELS_JSON_PARSE_ERROR } : {}),
    },
    // 并发版本号：放在快照**外面**（响应体形状保持不变，老客户端零影响）。
    { headers: { [REVISION_HEADER]: modelsConfigRevision(raw) } },
  );
}

export async function PUT(req: Request) {
  try {
    // ① 畸形 JSON 走 catch（500）；其余一切先过 ②。
    const body: unknown = await req.json();
    // ② 形状闸门：body 是对象，且 `providers` 是对象。`null` / 数组 / 字符串 / 缺 `providers`
    // 的 body 都在这里退回：`sanitizeModelsConfig` 对它们会退成 `{ providers: {} }`，而
    // `mergeModelsConfigSecrets` 对缺 `providers` 的 body 只是 `stripUiOnlyKeys()` 原样返回 ——
    // 一次 `{}` 的 PUT 就等于把用户的 models.json（连同凭据）清空。
    // 现有 UI 路径碰不到这条 400：GET 恒返回 `providers` 对象，客户端再兜一层 `?? {}`
    // （见 `validateModelsConfigShape()` 的注释）。
    const shape = validateModelsConfigShape(body);
    if (!shape.ok) {
      return apiErrorResponse(new Error(shape.summary), {
        context: "PUT /api/models-config",
        status: 400,
        code: shape.code,
        expose: true,
        extra: { fields: shape.issues },
      });
    }
    // ③ 读盘（解析失败 → 500，见下）。
    const disk = readModelsJson();
    // 磁盘文件解析失败时**不能**合并：`mergeModelsConfigSecrets()` 会认为「磁盘上没有凭据」，
    // 于是把本次 payload（`apiKey: ""`）写成一份无 key 的配置，覆盖掉那份可能还能手工抢救的
    // 文件 —— 凭据就再也取不回来了。宁可让保存失败。
    if (disk.parseError) {
      return apiErrorResponse(new Error("models.json 解析失败，拒绝覆盖"), {
        context: "PUT /api/models-config",
        status: 500,
      });
    }
    // ③b 并发栅栏：客户端带了 `X-Models-Config-Revision` 就必须和磁盘现值一致。
    // 没带 = 无条件写（老客户端、脚本、curl 零影响）。比较发生在 merge/写盘之前，
    // 冲突时磁盘字节一个都不动。
    const expectedRevision = req.headers.get(REVISION_HEADER);
    if (expectedRevision !== null) {
      const currentRevision = modelsConfigRevision(disk.raw);
      if (expectedRevision !== currentRevision) {
        return apiErrorResponse(new Error("配置已在别处被修改，请重新加载后再保存"), {
          context: "PUT /api/models-config",
          status: 409,
          code: CONFLICT_CODE,
          expose: true,
        });
      }
    }
    // ④ 字段闸门：数值范围与 model 身份。跑在 merge 之前：merge 只按名补回**非空**凭据，
    // 不会引入新的非法值，所以「先拦再合并」既拦住了非法写入，又让报错路径指向用户能改的字段。
    const fields = validateModelsConfigFields((body as { providers?: unknown }).providers);
    if (!fields.ok) {
      return apiErrorResponse(new Error(fields.summary), {
        context: "PUT /api/models-config",
        status: 400,
        code: fields.code,
        expose: true,
        extra: { fields: fields.issues },
      });
    }
    // 编辑器拿不到 key，所以 PUT 里空/缺省的凭据表示「保持不变」，不是「清空」：
    // 先和磁盘现值合并（纯函数，见 lib/models-config-secrets.ts），再走 sanitize 落盘。
    // 重命名 provider 由 `apiKeyFrom: { 新名: 旧名 }` 传递（浏览器侧只能算出映射，拿不到值）。
    const merged = mergeModelsConfigSecrets(body, disk.data);
    writeModelsJson(merged);
    invalidateModelsCache();
    // 回写新的 revision：客户端可以直接把它当作下一轮的基线（省掉一次 GET）。
    const nextRaw = readFileSync(getModelsPath(), "utf8");
    return NextResponse.json(
      { success: true },
      { headers: { [REVISION_HEADER]: modelsConfigRevision(nextRaw) } },
    );
  } catch (error) {
    return apiErrorResponse(error, { context: "PUT /api/models-config" });
  }
}
