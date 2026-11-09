/**
 * `models.json` 的**读盘口径**：与 pi 的加载器逐字一致。
 *
 * `ModelConfig.load()`（`@earendil-works/pi-coding-agent/dist/core/model-config.js`）读的是
 * `JSON.parse(stripJsonComments(stripBom(content)))` —— 也就是说 pi **接受** UTF-8 BOM、
 * `//` 行注释与尾逗号。这里说的「接受」是字面的：这类文件在 pi 里正常加载、provider 全在。
 *
 * 谁需要这个口径（三处，全部必须同源，否则同一份文件在不同路由里有两种命运）：
 * - `GET/PUT /api/models-config`（编辑器）—— 裸 `JSON.parse()` 会把 pi 能读的文件判成
 *   「解析失败」：面板列不出 provider，PUT 直接拒绝写盘。不损坏文件，但是个死路。
 * - `POST /api/models-config/test|discover` 的凭据回填 —— 读不出来就当「磁盘上没有 key」，
 *   测试按钮恒定 401。
 * - `/api/debug-models` —— 读不出来就当「一个 provider 都没配」。
 *
 * 两处**刻意**的宽窄选择：
 * - **空文件（或纯空白）按 `{ providers: {} }` 处理**，不报解析失败。空字节里没有任何可抢救的
 *   信息，而「永久拒绝写」意味着用户只能手改文件才能让面板重新可用。pi 自己对空文件报
 *   parse error，所以这是比 pi 更宽的一处 —— 宽的方向是「允许一次保存把它写回合法 JSON」。
 *   半截文件（有内容但语法断了）仍然报解析失败：那份内容可能还能手工抢救。
 * - **非对象 JSON 原样返回**（数组 / 字符串 / 数字）。这是改动**之前**的行为：`redactModelsConfigSecrets()`
 *   与 `mergeModelsConfigSecrets()` 各自把非对象当下游归位，本模块不做新的拒绝面。
 *
 * 注释的代价：写回是 `JSON.stringify()`，所以保存后注释与尾逗号会消失（pi 不需要它们，
 * 但手写文件的人在意）。`modelsJsonFeatures()` 让调用方能在保存前说清楚这件事。
 */

/** 去掉 UTF-8 BOM。`JSON.parse()` 见到 BOM 会抛错，pi 与 `stripBom` 都按「没有」处理。 */
export function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

/**
 * 去掉 `//` 行注释与尾逗号，字符串字面量内部的字符不受影响。
 *
 * 逐字抄自 SDK 的 `dist/utils/json.js`（该文件不在包的 `exports` 地图里，只能抄）；
 * `lib/models-config-json.test.mjs` 直接 import 那个 dist 文件做**差分断言** —— 上游正则一改，
 * 这里立刻红。不处理 `/* *\/` 块注释：pi 也不处理（它会让整份文件 parse error），
 * 所以我们同样报解析失败，而不是把一个 pi 读不了的文件当成可读。
 */
export function stripJsonComments(input: string): string {
  return input
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (m) => (m[0] === '"' ? m : ""))
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (m, tail) => tail ?? (m[0] === '"' ? m : ""));
}

export interface ModelsJsonFeatures {
  /** 有 `//` 行注释（字符串里的 `//` 不算，例如 `"https://…"`）。 */
  comments: boolean;
  /** 有尾逗号（`[1,]` / `{"a":1,}`）。 */
  trailingCommas: boolean;
}

/** 这份原始内容用了 pi 允许、但写回时会丢掉的写法没有。先摘掉字符串字面量再判断。 */
export function modelsJsonFeatures(raw: string): ModelsJsonFeatures {
  const withoutStrings = raw.replace(/"(?:\\.|[^"\\])*"/g, '""');
  return {
    comments: withoutStrings.includes("//"),
    trailingCommas: /,\s*[}\]]/.test(withoutStrings),
  };
}

/** 非数组的对象（`models.json` 的根与 `providers` 都必须是它）。 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export type ModelsJsonParseResult =
  /** `data` 是 JSON.parse 的结果（非对象原样返回，见文件头）。 */
  | { ok: true; data: Record<string, unknown> }
  /** 有内容但读不出来：调用方必须拒绝覆盖（syntax 错误 / 块注释 / 真正的损坏）。 */
  | { ok: false };

/** 按 pi 的口径解析 `models.json` 的原始内容。 */
export function parseModelsJsonContent(raw: string): ModelsJsonParseResult {
  const content = stripBom(raw);
  // 空字节里没有可抢救的信息：当作空配置，让一次保存就能把它写成合法 JSON。
  if (content.trim().length === 0) return { ok: true, data: { providers: {} } };
  try {
    return { ok: true, data: JSON.parse(stripJsonComments(content)) as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}
