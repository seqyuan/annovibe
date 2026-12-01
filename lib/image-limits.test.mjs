import assert from "node:assert/strict";
import test from "node:test";

const {
  DEFAULT_IMAGE_RESIZE_LIMITS,
  userDeclaredImageResize,
  withImageResizeLimits,
  parseImageResizeLimits,
} = await import("./image-limits.ts");

const NO_DECLARATION = { userDeclared: null };

/** pi-ai 目录里每个视觉模型都带着的同一组数字（`providers/data/*.json` 实测）。 */
const CATALOG_RESIZE = { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 };

test("没有 inputLimits 时补上默认值，且原对象一个字段都不动", () => {
  const model = { id: "alpha-fast", provider: "alpha", contextWindow: 128_000 };
  const result = withImageResizeLimits(model, NO_DECLARATION);
  assert.notEqual(result, model, "必须返回新对象（共享目录对象不能被就地改写）");
  assert.deepEqual(result.inputLimits?.images?.resize, DEFAULT_IMAGE_RESIZE_LIMITS);
  assert.equal(model.inputLimits, undefined, "原对象的 inputLimits 仍然是 undefined");
});

test("目录预置的 resize 必须被我们的默认值换掉（这是 15an 探针第一次红的原因）", () => {
  // 目录数据（pi-ai `providers/data/azure.json` 等）给每个视觉模型都写了这一组，
  // 所以「模型已声明 resize 就尊重」会把本模块变成对所有模型的空操作。
  const model = {
    id: "gpt-5-vision",
    provider: "azure",
    inputLimits: { images: { resize: { ...CATALOG_RESIZE }, maxPerMessage: 10 } },
  };
  const result = withImageResizeLimits(model, NO_DECLARATION);
  assert.notEqual(result, model);
  assert.deepEqual(result.inputLimits?.images?.resize, DEFAULT_IMAGE_RESIZE_LIMITS);
  assert.equal(result.inputLimits?.images?.resize.maxBytes, 1_000_000, "4.5MB 必须被换掉，不是被合并保留");
  assert.equal(result.inputLimits?.images?.maxPerMessage, 10, "别人声明的 images 字段随克隆保留");
  assert.deepEqual(
    model.inputLimits.images.resize,
    CATALOG_RESIZE,
    "共享目录对象一个字段都不能动（否则污染所有会话）",
  );
});

test("用户在 models.json 里声明了 resize：返回同一个对象，用户的值就是会话用的值", () => {
  const declared = { maxWidth: 800, maxHeight: 800, maxBytes: 200_000, jpegQuality: 70 };
  // pi 自己的合成已经把人写的 override 合进了模型对象（`provider-composer.js` 的
  // `applyModelOverride` → `mergeInputLimits`），所以「原样返回」就等于「用用户写的值」。
  const model = { id: "x", provider: "p", inputLimits: { images: { resize: { ...declared } } } };
  const result = withImageResizeLimits(model, { userDeclared: declared });
  // identity 断言是这条测试的全部意义：任何「补默认值」都会让用户的配置被悄悄改掉。
  assert.equal(result, model);
  assert.deepEqual(result.inputLimits?.images?.resize, declared);
});

test("用户声明的值不做上限钳制：比默认更宽也照用（显式选择优先于我们的默认）", () => {
  const declared = { maxBytes: 3_000_000 };
  // 合成后的模型 = 目录的 2000/4.5MB + 用户的 maxBytes 覆盖。
  const model = {
    id: "x",
    provider: "p",
    inputLimits: { images: { resize: { ...CATALOG_RESIZE, maxBytes: 3_000_000 } } },
  };
  const result = withImageResizeLimits(model, { userDeclared: declared });
  assert.equal(result, model);
  assert.equal(result.inputLimits?.images?.resize.maxBytes, 3_000_000, "3MB > 1MB，但用户写的就是用户的值");
});

test("只声明了 maxPerMessage（没有 resize）时，它必须随克隆保留，不能丢", () => {
  const model = { id: "x", provider: "p", inputLimits: { images: { maxPerMessage: 4, maxPerRequest: 20 } } };
  const result = withImageResizeLimits(model, NO_DECLARATION);
  assert.notEqual(result, model);
  assert.equal(result.inputLimits?.images?.maxPerMessage, 4);
  assert.equal(result.inputLimits?.images?.maxPerRequest, 20);
  assert.deepEqual(result.inputLimits?.images?.resize, DEFAULT_IMAGE_RESIZE_LIMITS);
  assert.equal(model.inputLimits?.images?.resize, undefined, "原对象没被补上 resize");
});

test("inputLimits 的其它键（maxRequestBytes）同样保留", () => {
  const model = { id: "x", provider: "p", inputLimits: { maxRequestBytes: 8_000_000 } };
  const result = withImageResizeLimits(model, NO_DECLARATION);
  assert.equal(result.inputLimits?.maxRequestBytes, 8_000_000);
  assert.deepEqual(result.inputLimits?.images?.resize, DEFAULT_IMAGE_RESIZE_LIMITS);
  assert.notEqual(result.inputLimits, model.inputLimits, "外层 inputLimits 也是新对象");
});

test("默认值必须真的比 SDK 默认更紧（4.5MB / 2000px），否则这个模块没有意义", () => {
  const SDK_DEFAULT_MAX_BYTES = 4.5 * 1024 * 1024;
  const SDK_DEFAULT_MAX_SIDE = 2000;
  assert.ok(DEFAULT_IMAGE_RESIZE_LIMITS.maxBytes < SDK_DEFAULT_MAX_BYTES, "maxBytes 必须小于 4.5MB");
  assert.ok(DEFAULT_IMAGE_RESIZE_LIMITS.maxWidth <= SDK_DEFAULT_MAX_SIDE, "maxWidth 不能超过 SDK 的 2000");
  assert.ok(DEFAULT_IMAGE_RESIZE_LIMITS.maxHeight <= SDK_DEFAULT_MAX_SIDE, "maxHeight 不能超过 SDK 的 2000");
  for (const key of ["maxWidth", "maxHeight", "maxBytes", "jpegQuality"]) {
    assert.ok(Number.isInteger(DEFAULT_IMAGE_RESIZE_LIMITS[key]) && DEFAULT_IMAGE_RESIZE_LIMITS[key] > 0, key);
  }
  assert.ok(DEFAULT_IMAGE_RESIZE_LIMITS.jpegQuality >= 1 && DEFAULT_IMAGE_RESIZE_LIMITS.jpegQuality <= 100);
});

test("两次克隆互不共享 resize 对象（共享会让一处改动改到另一处）", () => {
  const model = { id: "x", provider: "p" };
  const a = withImageResizeLimits(model, NO_DECLARATION);
  const b = withImageResizeLimits(model, NO_DECLARATION);
  assert.notEqual(a.inputLimits?.images?.resize, b.inputLimits?.images?.resize);
});

test("线上投影只给四个数字字段；非数字/缺失一律丢弃", () => {
  assert.deepEqual(
    parseImageResizeLimits({ maxWidth: 1568, maxHeight: 1568, maxBytes: 1_000_000, jpegQuality: 82 }),
    { maxWidth: 1568, maxHeight: 1568, maxBytes: 1_000_000, jpegQuality: 82 },
  );
  assert.deepEqual(parseImageResizeLimits({ maxBytes: 500_000, maxWidth: "1568" }), { maxBytes: 500_000 });
  for (const bad of [undefined, null, "x", 42, [], {}, { maxBytes: 0 }, { maxBytes: Number.NaN }]) {
    assert.equal(parseImageResizeLimits(bad), null, `value=${JSON.stringify(bad)}`);
  }
});

test("userDeclaredImageResize：读 models[] 里 id 匹配的那一条", () => {
  const modelsJson = {
    providers: {
      alpha: {
        models: [
          { id: "other", inputLimits: { images: { resize: { maxBytes: 111 } } } },
          { id: "alpha-fast", inputLimits: { images: { resize: { maxBytes: 3_000_000, maxWidth: 1024 } } } },
        ],
      },
    },
  };
  assert.deepEqual(userDeclaredImageResize(modelsJson, "alpha", "alpha-fast"), {
    maxBytes: 3_000_000,
    maxWidth: 1024,
  });
  assert.equal(userDeclaredImageResize(modelsJson, "alpha", "unknown"), null);
  assert.equal(userDeclaredImageResize(modelsJson, "beta", "alpha-fast"), null);
});

test("userDeclaredImageResize：modelOverrides.<id> 也认，且优先于 models[]（pi 自己的层级）", () => {
  const modelsJson = {
    providers: {
      alpha: {
        models: [{ id: "alpha-fast", inputLimits: { images: { resize: { maxBytes: 3_000_000 } } } }],
        modelOverrides: { "alpha-fast": { inputLimits: { images: { resize: { maxBytes: 700_000 } } } } },
      },
    },
  };
  assert.deepEqual(userDeclaredImageResize(modelsJson, "alpha", "alpha-fast"), { maxBytes: 700_000 });
  // 目录模型（models[] 里没有它）也能靠 override 声明。
  const overrideOnly = {
    providers: { alpha: { modelOverrides: { "catalog-model": { inputLimits: { images: { resize: { maxWidth: 900 } } } } } } },
  };
  assert.deepEqual(userDeclaredImageResize(overrideOnly, "alpha", "catalog-model"), { maxWidth: 900 });
});

test("userDeclaredImageResize：没声明 / 形状坏了都答 null，且绝不 throw", () => {
  const cases = [
    undefined,
    null,
    "x",
    42,
    [],
    {},
    { providers: null },
    { providers: "x" },
    { providers: { alpha: "x" } },
    { providers: { alpha: {} } },
    { providers: { alpha: { models: "x" } } },
    { providers: { alpha: { models: [null, 42, { id: "alpha-fast" }] } } },
    { providers: { alpha: { models: [{ id: "alpha-fast", inputLimits: { images: { resize: "x" } } }] } } },
    { providers: { alpha: { models: [{ id: "alpha-fast", inputLimits: { images: { resize: { maxBytes: 0 } } } }] } } },
    { providers: { alpha: { modelOverrides: "x", models: [{ id: "alpha-fast" }] } } },
  ];
  for (const modelsJson of cases) {
    assert.equal(
      userDeclaredImageResize(modelsJson, "alpha", "alpha-fast"),
      null,
      `value=${JSON.stringify(modelsJson)}`,
    );
  }
});
