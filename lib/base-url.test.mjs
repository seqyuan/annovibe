import assert from "node:assert/strict";
import test from "node:test";

const { normalizeBaseUrl } = await import("./base-url.ts");
// 客户端侧（`lib/base-url.ts`）与服务端发现侧（`lib/model-discovery.ts`）各有一份实现：
// 前者要能被 client component 引入（discovery 依赖 `node:net`），后者不能引入相对运行时 import
// （`node --experimental-strip-types` 跑单测要求带扩展名）。两份必须对同一输入给同一结果。
const { normalizeBaseUrl: serverNormalizeBaseUrl } = await import("./model-discovery.ts");

test("normalizeBaseUrl trims and strips trailing slashes", () => {
  assert.equal(normalizeBaseUrl("  https://api.example.com/v1/  "), "https://api.example.com/v1");
  assert.equal(normalizeBaseUrl("https://api.example.com///"), "https://api.example.com");
  assert.equal(normalizeBaseUrl("https://api.example.com"), "https://api.example.com");
  assert.equal(normalizeBaseUrl("   "), "");
});

test("the client and server copies agree", () => {
  for (const value of [
    "https://api.example.com/v1/",
    "https://api.example.com//",
    " http://127.0.0.1:8080/v1 ",
    "",
    "   ",
    "https://api.example.com",
  ]) {
    assert.equal(normalizeBaseUrl(value), serverNormalizeBaseUrl(value), `mismatch for ${JSON.stringify(value)}`);
  }
});
