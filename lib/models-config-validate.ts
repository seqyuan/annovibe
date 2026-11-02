/**
 * `PUT /api/models-config` 的写盘闸门（纯函数、零 import）。
 *
 * 为什么不直接 import SDK 的 `ModelsConfigSchema`：它没有从包根导出（只有
 * `dist/core/model-config.js` 深路径），把 typebox 依赖和 SDK 的版本行为拉进 route 意味着一次
 * SDK 升级就会**静默改变我们拒绝什么**。规则表因此手写，逐条在注释里写明出处。
 *
 * 职责分界：本模块**只拒绝**；`lib/models-config-sanitize.ts` **只收敛**（补齐必填项、删掉必然非法
 * 的值）。route 的管线是 `① body → ② 形状 → ③ 读盘 → merge → sanitize → 写盘`，
 * 校验跑在 `sanitizeModelsConfig()` **之前**：sanitize 会静默丢弃空 id 的 model 行，跑在它后面就
 * 只剩「你刚才那行不见了」这种无法定位的错误。
 *
 * 零 import 还有一个用途：客户端（`components/ModelsConfig.tsx` 的 footer）也用同一份规则判断
 * 「现在能不能保存」，服务端与浏览器不能有第二套口径。
 */

export interface ModelsConfigIssue {
  /** 用 `.` 连接的字段路径，例如 `providers.alpha.models.0.contextWindow`。 */
  path: string;
  message: string;
}

export type ModelsConfigValidation =
  | { ok: true }
  | { ok: false; code: string; summary: string; issues: ModelsConfigIssue[] };

/** `providers` 缺失 / 不是对象。 */
export const MODELS_CONFIG_SHAPE_CODE = "MODELS_CONFIG_SHAPE";
export const MODELS_CONFIG_SHAPE_SUMMARY = "models.json 必须包含 providers 对象";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * ② 形状闸门：body 是对象，且 `providers` 是对象（`ModelsConfigSchema.providers` 是
 * `Type.Record(Type.String(), ProviderConfigSchema)`，必填、必须先是对象）。
 *
 * 为什么对现有 UI 路径零影响：`GET` 恒返回 `providers` 对象（`redactModelsConfigSecrets` 对非
 * 对象按 `{}` 归位），客户端 `fetchModelsConfig()` 再兜一层 `providers: data.providers ?? {}`。
 * 所以编辑器保存路径送来的 body 一定带 `providers`；能触发这条 400 的只有脚本 / 手写请求，
 * 而那种请求在 merge 阶段会被 `stripUiOnlyKeys()` 原样写盘 —— 一次 `{}` 就能把用户的
 * models.json（含凭据）清空。
 */
export function validateModelsConfigShape(body: unknown): ModelsConfigValidation {
  if (!isPlainObject(body)) {
    return {
      ok: false,
      code: MODELS_CONFIG_SHAPE_CODE,
      summary: "models.json 必须是一个 JSON 对象",
      issues: [{ path: "root", message: "请求体必须是一个 JSON 对象" }],
    };
  }
  if (!isPlainObject(body.providers)) {
    return {
      ok: false,
      code: MODELS_CONFIG_SHAPE_CODE,
      summary: MODELS_CONFIG_SHAPE_SUMMARY,
      issues: [{ path: "providers", message: "缺少 providers 对象" }],
    };
  }
  return { ok: true };
}
