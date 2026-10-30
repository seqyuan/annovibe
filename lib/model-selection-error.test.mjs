import assert from "node:assert/strict";
import test from "node:test";

const {
  MODEL_ERROR_CODES,
  MODEL_ERROR_STATUS,
  ModelSelectionError,
  toModelSelectionError,
} = await import("./model-selection-error.ts");

test("notFound 错误带错误码、422 与可操作文案", () => {
  const error = new ModelSelectionError(MODEL_ERROR_CODES.notFound, "deepseek", "deepseek-chat");
  assert.equal(error.code, "MODEL_NOT_FOUND");
  assert.equal(error.status, 422);
  assert.equal(MODEL_ERROR_STATUS.MODEL_NOT_FOUND, 422);
  assert.match(error.message, /未找到模型 deepseek\/deepseek-chat/);
  assert.match(error.message, /设置 › 模型/);
  assert.ok(error instanceof Error);
  assert.equal(error.name, "ModelSelectionError");
});

test("noCredentials 错误带错误码、422 与可操作文案", () => {
  const error = new ModelSelectionError(MODEL_ERROR_CODES.noCredentials, "anthropic", "claude-sonnet-4");
  assert.equal(error.code, "NO_MODEL_CREDENTIALS");
  assert.equal(error.status, 422);
  assert.equal(MODEL_ERROR_STATUS.NO_MODEL_CREDENTIALS, 422);
  assert.match(error.message, /没有可用凭据/);
  assert.match(error.message, /API Key/);
});

test("未提供 provider/modelId 时文案退化为「该模型」", () => {
  const error = new ModelSelectionError(MODEL_ERROR_CODES.notFound);
  assert.match(error.message, /未找到模型 该模型/);
});

test("toModelSelectionError 识别 pi 的 Model not found", () => {
  const converted = toModelSelectionError(new Error("Model not found: p/m"), "p", "m");
  assert.ok(converted instanceof ModelSelectionError);
  assert.equal(converted.code, "MODEL_NOT_FOUND");
  assert.match(converted.message, /未找到模型 p\/m/);
});

test("toModelSelectionError 识别凭据缺失（大小写不敏感）", () => {
  const signals = [
    "No API key found for provider anthropic",
    "missing api key",
    "No credentials stored for provider openai",
    "Not authenticated — please run login",
    "Unauthorized: invalid API key for this model",
  ];
  for (const message of signals) {
    const converted = toModelSelectionError(new Error(message), "p", "m");
    assert.ok(converted instanceof ModelSelectionError, message);
    assert.equal(converted.code, "NO_MODEL_CREDENTIALS", message);
  }
});

test("unauthorized 只有在提到 model / api key 时才算凭据问题", () => {
  assert.equal(toModelSelectionError(new Error("Unauthorized")), null);
  assert.equal(toModelSelectionError(new Error("401 unauthorized for upstream request")), null);
  const converted = toModelSelectionError(new Error("Unauthorized for model gpt-5"));
  assert.equal(converted?.code, "NO_MODEL_CREDENTIALS");
});

test("无关错误返回 null", () => {
  assert.equal(toModelSelectionError(new Error("ECONNRESET")), null);
  assert.equal(toModelSelectionError(new Error("Conversation is too short to compact")), null);
  assert.equal(toModelSelectionError(""), null);
  assert.equal(toModelSelectionError(undefined), null);
  assert.equal(toModelSelectionError(null), null);
  assert.equal(toModelSelectionError({ code: 42 }), null);
});

test("toModelSelectionError 对已是 ModelSelectionError 的输入保持幂等", () => {
  const original = new ModelSelectionError(MODEL_ERROR_CODES.noCredentials, "p", "m");
  assert.equal(toModelSelectionError(original), original);
});
