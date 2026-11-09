/**
 * `PUT /api/models-config` 的整条写盘管线，**一个同步函数**。
 *
 * 为什么必须是同步的：管线里的「读盘 → 比对 revision → 合并 → 写盘」是一段
 * check-then-act，它之所以在同进程内没有竞态，**不是因为乐观**，而是因为 Node 单线程 +
 * 这一段没有 `await`：
 *
 * - 请求 A 与 B 都停在 `await req.json()`（唯一的挂起点）；
 * - A 的临界区同步跑完（读 R → 写 R'），B 的临界区才开始，于是 B 读到的是 R'；
 * - B 带的是 R → `409`，而不是「两票都通过、后写的静默覆盖」。
 *
 * 也就是说：**在临界区里加任何一个 `await` 都会把 revision 栅栏变成装饰品**（两个请求会
 * 各自读到同一份旧盘）。所以这段代码被抽到这里、由 `lib/models-config-write.test.mjs`
 * 直接测「第二次写必须冲突」，而不是靠路由的端到端断言间接覆盖 —— 后者要等到有人真的
 * 在浏览器里同时开两个标签页才会红。
 *
 * 仍然存在的窗口（记在 `docs/tech-debt.md` §25）：**跨进程**。两个 `next start` / 一个
 * dev server + 一个生产实例共享同一个 `~/.pi/agent` 时，两侧的临界区可以真正并行；
 * 要堵它需要 `<file>.lock`（`wx` 创建 + 持有者探活），成本比这一段高一个量级，
 * 触发条件写在债务条目里。
 *
 * 顺序不可调换（每一步的注释都写了原因）：
 * `① 形状 → ② 读盘 → ③ 读盘失败即拒 → ④ revision → ⑤ 字段 → ⑥ merge → ⑦ sanitize+写盘`。
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { modelsConfigRevision } from "./models-config-revision.ts";
import { isPlainRecord, modelsJsonFeatures, parseModelsJsonContent, type ModelsJsonFeatures } from "./models-config-json.ts";
import { isDanglingLink, resolveModelsJsonTarget } from "./models-config-target.ts";
import { sanitizeModelsConfig } from "./models-config-sanitize.ts";
import { mergeModelsConfigSecrets } from "./models-config-secrets.ts";
import {
  validateModelsConfigFields,
  validateModelsConfigShape,
  type ModelsConfigIssue,
} from "./models-config-validate.ts";

/** 读盘失败的三类。处置相同（拒绝写盘），**文案必须不同**：说错了会把人引向错误的方向。 */
export type ModelsJsonFailure = "parse" | "unreadable" | "dangling-link";

export const MODELS_JSON_FAILURE_MESSAGE: Record<ModelsJsonFailure, string> = {
  parse: "models.json 解析失败：当前按空配置显示，保存会被拒绝（请先修复文件语法）",
  unreadable: "models.json 读不出来（权限不足或不是普通文件）：当前按空配置显示，保存会被拒绝",
  "dangling-link": "models.json 是失效的符号链接（指向的文件不存在）：保存会被拒绝，请修好链接或删掉它",
};

/** 并发冲突的稳定 code：客户端据此决定「重新载入」而不是把错误文案直接甩给用户。 */
export const MODELS_CONFIG_CONFLICT_CODE = "MODELS_CONFIG_CONFLICT";

export interface ModelsJsonSnapshot {
  data: Record<string, unknown>;
  /** 原始字节（`null` = 文件不存在 / 读不出来）。revision 由它算出，避免再读一次盘。 */
  raw: string | null;
  /** 读盘失败的原因，`null` = 读成功。 */
  failure: ModelsJsonFailure | null;
  /** 文件里有 `//` 注释 / 尾逗号：pi 能读，写回时会丢，需要提前告诉用户。 */
  features: ModelsJsonFeatures;
}

const NO_JSONC_FEATURES: ModelsJsonFeatures = { comments: false, trailingCommas: false };

/**
 * 读磁盘上的 `models.json`，区分「文件不存在」「读不出来」「解析失败」。
 *
 * 三者都返回空配置，但只有第二种与第三种需要上层警惕：合并凭据时「磁盘上没有 key」和
 * 「磁盘读不出来 key」是完全不同的前提，后者直接写盘等于凭据不可恢复。
 */
export function readModelsJson(path: string): ModelsJsonSnapshot {
  // 失效符号链接是最先要认出来的一种「看起来不存在」：`existsSync()` 对它是 false，
  // 当成「文件还没建」就会在一次保存里把用户的链接换成普通文件（见 `models-config-target.ts`）。
  if (isDanglingLink(path)) {
    return { data: { providers: {} }, raw: null, failure: "dangling-link", features: NO_JSONC_FEATURES };
  }
  if (!existsSync(path)) return { data: { providers: {} }, raw: null, failure: null, features: NO_JSONC_FEATURES };
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    // 权限不足 / 不是普通文件：与「语法坏了」分开报，两者的修法完全不同。
    return { data: { providers: {} }, raw: null, failure: "unreadable", features: NO_JSONC_FEATURES };
  }
  // 口径与 pi 的加载器一致（BOM / `//` 注释 / 尾逗号 / 空文件），见 `models-config-json.ts`。
  const parsed = parseModelsJsonContent(raw);
  if (!parsed.ok) return { data: { providers: {} }, raw, failure: "parse", features: NO_JSONC_FEATURES };
  return { data: parsed.data, raw, failure: null, features: modelsJsonFeatures(raw) };
}

/**
 * 「尽力而为」的读盘：读不出来一律按空配置（`{ providers: {} }`）。
 *
 * 供**只需要内容**的读者共用：`models-config/test|discover` 的凭据回填、`/api/models` 的
 * 已配置 provider / 用户模型清单、`/api/debug-models`。这些地方一个都不写盘，所以
 * `readModelsJson()` 的失败分类对它们没有意义 —— 有意义的是**口径一致**：带 `//` 注释或
 * BOM 的文件 pi 能加载，任何一处退回裸 `JSON.parse()` 就会把「pi 明明读得到」的 provider
 * 看成「没配置」，症状分别是测试恒定 401（凭据回填读不到）、模型选择器把整份内置目录都列出来
 * 且用户手写的 contextWindow / thinkingLevelMap 被忽略。
 * 与 `readModelsJson()` 共用同一个解析器，这条口径只有一处真源。
 */
export function readModelsJsonBestEffort(path: string): Record<string, unknown> {
  const snapshot = readModelsJson(path);
  return snapshot.failure === null && isPlainRecord(snapshot.data) ? snapshot.data : { providers: {} };
}

/**
 * 归一化（`sanitizeModelsConfig`）后原子写盘；符号链接写穿，链接本身保留。
 *
 * 失效链接返回结果而不是 throw：它是**用户能修**的状态（修好链接 / 删掉它），必须带着
 * 那句文案出去。真正的基础设施错误（EACCES 之类）仍然 throw —— 那不是用户能操作的。
 */
export function writeModelsJson(
  path: string,
  data: Record<string, unknown>,
): { ok: true } | { ok: false; reason: "dangling-link" } {
  // 失效链接在 `writeModelsConfigSync` 的 ③ 已经拒过了；这里再解析一次是防那一瞬之后链接刚坏掉。
  const target = resolveModelsJsonTarget(path);
  if (!target.ok) return { ok: false, reason: target.reason };
  const dir = dirname(target.path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(target.path, JSON.stringify(sanitizeModelsConfig(data), null, 2));
  return { ok: true };
}

export type ModelsConfigWriteResult =
  | { ok: true; revision: string }
  | {
    ok: false;
    status: 400 | 409 | 500;
    /** 稳定 code（400/409 有，500 没有：那是「文件本身读不出来」，不是请求的问题）。 */
    code?: string;
    message: string;
    /** 400 的字段路径，供 footer / 脚本定位。 */
    issues?: ModelsConfigIssue[];
  };

export interface ModelsConfigWriteInput {
  /** `~/.pi/agent/models.json` 的路径（调用方给，本模块不认 SDK / 环境变量）。 */
  path: string;
  /** `PUT` 的请求体。 */
  body: unknown;
  /** `X-Models-Config-Revision` 头；`null` = 客户端没带 = 无条件写。 */
  expectedRevision: string | null;
}

const CONFLICT_MESSAGE = "配置已在别处被修改，请重新加载后再保存";

/**
 * 执行一次写盘。**同步**（见文件头：这是 revision 栅栏成立的前提）。
 *
 * 返回的 `revision` 是落盘后的内容版本号，客户端可以直接当作下一轮的基线。
 */
export function writeModelsConfigSync(input: ModelsConfigWriteInput): ModelsConfigWriteResult {
  const { path, body, expectedRevision } = input;

  // ① 形状闸门：body 是对象，且 `providers` 是对象。`null` / 数组 / 字符串 / 缺 `providers`
  // 的 body 都在这里退回：`sanitizeModelsConfig` 对它们会退成 `{ providers: {} }`，而
  // `mergeModelsConfigSecrets` 对缺 `providers` 的 body 只是 `stripUiOnlyKeys()` 原样返回 ——
  // 一次 `{}` 的 PUT 就等于把用户的 models.json（连同凭据）清空。
  const shape = validateModelsConfigShape(body);
  if (!shape.ok) {
    return { ok: false, status: 400, code: shape.code, message: shape.summary, issues: shape.issues };
  }

  // ② 读盘。
  const disk = readModelsJson(path);

  // ③ 读不出来时**不能**合并：`mergeModelsConfigSecrets()` 会认为「磁盘上没有凭据」，
  // 于是把本次 payload（`apiKey: ""`）写成一份无 key 的配置，覆盖掉那份可能还能手工抢救的
  // 文件 —— 凭据就再也取不回来了。宁可让保存失败。
  if (disk.failure) {
    return { ok: false, status: 500, message: `${MODELS_JSON_FAILURE_MESSAGE[disk.failure]}（未写盘）` };
  }

  // ④ 并发栅栏：客户端带了版本号就必须和磁盘现值一致（比较发生在 merge/写盘之前，
  // 冲突时磁盘字节一个都不动）。不带 = 无条件写（老客户端、脚本、curl 零影响）。
  if (expectedRevision !== null && expectedRevision !== modelsConfigRevision(disk.raw)) {
    return { ok: false, status: 409, code: MODELS_CONFIG_CONFLICT_CODE, message: CONFLICT_MESSAGE };
  }

  // ⑤ 字段闸门：数值范围与 model 身份。跑在 merge 之前：merge 只按名补回**非空**凭据，
  // 不会引入新的非法值，所以「先拦再合并」既拦住了非法写入，又让报错路径指向用户能改的字段。
  const fields = validateModelsConfigFields((body as { providers?: unknown }).providers);
  if (!fields.ok) {
    return { ok: false, status: 400, code: fields.code, message: fields.summary, issues: fields.issues };
  }

  // ⑥ 合并凭据：编辑器拿不到 key，所以空/缺省表示「保持不变」而不是「清空」；
  // 重命名 provider 由 `apiKeyFrom: { 新名: 旧名 }` 传递（浏览器侧只能算出映射，拿不到值）。
  const merged = mergeModelsConfigSecrets(body, disk.data);

  // ⑦ 写盘（sanitize → 原子写）。链接在这一瞬坏掉也要给出同一句可操作的文案。
  const written = writeModelsJson(path, merged);
  if (!written.ok) {
    return { ok: false, status: 500, message: `${MODELS_JSON_FAILURE_MESSAGE[written.reason]}（未写盘）` };
  }
  // 回写新的 revision：读的是刚写下去的字节，所以它一定与磁盘一致（含 sanitize 的收敛结果）。
  return { ok: true, revision: modelsConfigRevision(readFileSync(path, "utf8")) };
}
