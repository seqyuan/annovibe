/**
 * 「切模型失败」的领域错误。
 *
 * pi 抛的是内部消息（`Model not found: p/m`、`No API key for provider …`），
 * 以前会被 `apiErrorResponse` 洗成 `500 "Internal server error"`，用户既不知道
 * 原因也不知道下一步。这里把这类失败收敛成一个带错误码和 HTTP 状态的错误，
 * 路由层再以 `422 + code + expose` 返回，前端就能原地给出「去配置模型」。
 *
 * 无 value import，`npm test` 可直接 import 本文件。
 */

export const MODEL_ERROR_CODES = {
  notFound: "MODEL_NOT_FOUND",
  noCredentials: "NO_MODEL_CREDENTIALS",
} as const;

export type ModelErrorCode = (typeof MODEL_ERROR_CODES)[keyof typeof MODEL_ERROR_CODES];

/** 两种失败都是「当前配置下这个模型不可用」，用 422 而不是 500。 */
export const MODEL_ERROR_STATUS: Record<ModelErrorCode, number> = {
  [MODEL_ERROR_CODES.notFound]: 422,
  [MODEL_ERROR_CODES.noCredentials]: 422,
};

const SETTINGS_HINT = "「设置 › 模型」";

function messageFor(code: ModelErrorCode, provider?: string, modelId?: string): string {
  const target = provider && modelId ? `${provider}/${modelId}` : "该模型";
  switch (code) {
    case MODEL_ERROR_CODES.notFound:
      return `未找到模型 ${target}，请到${SETTINGS_HINT}检查配置`;
    case MODEL_ERROR_CODES.noCredentials:
      return `模型 ${target} 没有可用凭据，请到${SETTINGS_HINT}补全 API Key 或登录`;
    default:
      return `模型 ${target} 当前不可用`;
  }
}

export class ModelSelectionError extends Error {
  readonly code: ModelErrorCode;
  readonly status: number;
  /** 便于调用方复用（未提供时文案退化为「该模型」）。 */
  readonly provider?: string;
  readonly modelId?: string;

  constructor(code: ModelErrorCode, provider?: string, modelId?: string) {
    super(messageFor(code, provider, modelId));
    this.name = "ModelSelectionError";
    this.code = code;
    this.status = MODEL_ERROR_STATUS[code];
    this.provider = provider;
    this.modelId = modelId;
  }
}

/** pi / provider 抛出的「模型不存在」信号。 */
const NOT_FOUND_SIGNALS = ["model not found"];
/** 明确的凭据缺失信号。 */
const CREDENTIAL_SIGNALS = [
  "no api key",
  "missing api key",
  "no credentials",
  "not authenticated",
];
/** 过于宽泛，只有同时提到 model / api key 时才当作凭据问题。 */
const UNAUTHORIZED_SIGNAL = "unauthorized";

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message || error.name;
  return "";
}

/**
 * 把未知错误转换成可展示的模型选择错误；认不出来返回 `null`（调用方原样抛出）。
 *
 * `provider` / `modelId` 用于生成「未找到模型 p/m…」这类可操作文案，可省略。
 */
export function toModelSelectionError(
  error: unknown,
  provider?: string,
  modelId?: string,
): ModelSelectionError | null {
  if (error instanceof ModelSelectionError) return error;

  const message = errorMessage(error).toLowerCase();
  if (!message) return null;

  for (const signal of NOT_FOUND_SIGNALS) {
    if (message.includes(signal)) {
      return new ModelSelectionError(MODEL_ERROR_CODES.notFound, provider, modelId);
    }
  }
  for (const signal of CREDENTIAL_SIGNALS) {
    if (message.includes(signal)) {
      return new ModelSelectionError(MODEL_ERROR_CODES.noCredentials, provider, modelId);
    }
  }
  if (message.includes(UNAUTHORIZED_SIGNAL)
    && (message.includes("model") || message.includes("api key"))) {
    return new ModelSelectionError(MODEL_ERROR_CODES.noCredentials, provider, modelId);
  }
  return null;
}
