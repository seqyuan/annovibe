/**
 * 保存冲突（409）后的三方合并 —— 零 value import，`npm test` 直接加载。
 *
 * 为什么存在：`PUT /api/models-config` 撞 409（磁盘在编辑期间被别处改过）时，旧实现
 * 直接 `applyLoadedConfig(latest)` 整份重载，**用户本次全部编辑丢失**。这里把「仍有效的
 * 草稿改动保留、与磁盘冲突的让位并报告」纯函数化（借鉴方案 v2 P3）。服务端 revision
 * fence 不动（`lib/models-config-write.ts` 的同步管线），合并只发生在客户端 409 分支。
 *
 * 三方：`base`（载入时的脱敏基线）/ `draft`（当前编辑器，可能含用户输入的明文 key/header）/
 * `latest`（刚 GET 的磁盘最新，凭据恒脱敏为 ""）。
 *
 * 粒度与规则（闭集，被 lib/models-config-conflict-merge.test.mjs 钉住）：
 * - providers 按名；provider 标量字段（baseUrl/api/compat）逐项；models[] **按 id**（entry 级）；
 *   headers / modelOverrides 按键。
 * - draft 未改（== base）→ 取 latest；draft 改了且 latest 该处仍 == base → 保留 draft；
 *   两者都改 → latest 胜（进 replaced）。
 * - 结构删除：latest 删 → latest 胜（不复活，draft 的编辑进 replaced）；
 *   draft 删 + latest 未改 → 保留删除；draft 删 + latest 改了 → **修改胜**（复活，删除进 replaced）。
 * - 凭据特殊：latest 的 apiKey / header 值恒 ""，**值层不存在冲突**；draft 非空明文才算编辑，
 *   空值不是「改成了空」。header 的**键存在性**按结构规则合并。
 * - models[] 顺序：latest 的存活条目保持原序，draft 新增按 draft 顺序追加。
 *
 * 意图旁表（随 PUT 提交的别名/墓碑）一并重建：
 * - headerRemovals / apiKeyRemoved：目标已达成（键/provider 已不在）→ 静默 drop；否则保留。
 * - apiKeyFrom / modelIdFrom：回取条件不成立 → drop 并进 `dropped`（banner 必须告知，
 *   因为改名/改 id 后凭据回取不到了）。**dropped 与 merged 是否等于 latest 无关**（复审修正 C）。
 */

// ── 结构类型（duck-typed，保持零 import；真实类型见 ModelsConfigTree / header-draft）──
type HeaderMap = Record<string, string>;
interface ModelLike { id?: string; headers?: HeaderMap }
interface ProviderLike {
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  headers?: HeaderMap;
  compat?: Record<string, unknown>;
  models?: ModelLike[];
  modelOverrides?: Record<string, unknown>;
}
interface ConfigLike { providers?: Record<string, ProviderLike> }
interface HeaderRemovalLike { provider: string; kind?: string; modelId?: string; names: string[] }

export interface ConflictIntents {
  apiKeyFrom: Record<string, string> | null;
  modelIdFrom: Map<string, Map<string, string>>;
  headerRemovals: HeaderRemovalLike[];
  apiKeyRemoved: Record<string, true>;
}

export interface ConflictChange { label: string }

export interface ConflictMergeResult {
  merged: ConfigLike;
  kept: ConflictChange[];
  replaced: ConflictChange[];
  dropped: ConflictChange[];
  intents: ConflictIntents;
  freshProviderNames: Record<string, true>;
}

// ── 工具 ──────────────────────────────────────────────────────────────────────
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(",")}}`;
}
const sameJson = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const has = (obj: Record<string, unknown> | undefined, key: string) =>
  Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

type Verdict = "latest" | "kept" | "replaced";
/** 三方取值：draft 未改→latest；latest 未改→draft；都改→latest。 */
function threeWay(base: unknown, draft: unknown, latest: unknown): { value: unknown; verdict: Verdict } {
  if (sameJson(draft, base)) return { value: latest, verdict: "latest" };
  if (sameJson(latest, base)) return { value: draft, verdict: "kept" };
  return { value: latest, verdict: "replaced" };
}

// ── provider 级合并 ───────────────────────────────────────────────────────────
function mergeHeaders(
  base: HeaderMap | undefined,
  draft: HeaderMap | undefined,
  latest: HeaderMap | undefined,
  label: string,
  kept: ConflictChange[],
  replaced: ConflictChange[],
): HeaderMap | undefined {
  const out: HeaderMap = {};
  const keys = new Set([...Object.keys(base ?? {}), ...Object.keys(draft ?? {}), ...Object.keys(latest ?? {})]);
  for (const key of keys) {
    const inBase = has(base, key), inDraft = has(draft, key), inLatest = has(latest, key);
    const draftVal = draft?.[key];
    if (inDraft && inLatest) {
      // 键都在：draft 非空明文 = 编辑，否则用 latest（脱敏 ""）。
      out[key] = nonEmpty(draftVal) ? draftVal : (latest?.[key] ?? "");
      if (nonEmpty(draftVal)) kept.push({ label: `${label} header「${key}」` });
    } else if (inDraft && !inLatest) {
      if (!inBase) {
        // draft 新增的键，latest 没有 → 保留。
        out[key] = draftVal ?? "";
        kept.push({ label: `${label} header「${key}」` });
      } else {
        // latest 删了键：latest 胜（不复活）。draft 若填了明文则报告被替换。
        if (nonEmpty(draftVal)) replaced.push({ label: `${label} header「${key}」（磁盘已删除）` });
      }
    } else if (!inDraft && inLatest) {
      if (inBase) {
        // draft 删了键。header 值层 latest 恒 ""，键仍在 latest = 存在性未变 → 保留删除。
        // （删除意图由 headerRemovals 墓碑承载，这里不复活。）
      } else {
        // latest 新增的键，draft 没有 → 取 latest。
        out[key] = latest?.[key] ?? "";
      }
    }
    // 两边都没有 → 跳过。
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mergeModels(
  base: ModelLike[] | undefined,
  draft: ModelLike[] | undefined,
  latest: ModelLike[] | undefined,
  label: string,
  kept: ConflictChange[],
  replaced: ConflictChange[],
): ModelLike[] | undefined {
  const byId = (list: ModelLike[] | undefined) => {
    const m = new Map<string, ModelLike>();
    for (const e of list ?? []) if (typeof e?.id === "string" && e.id) m.set(e.id, e);
    return m;
  };
  const baseM = byId(base), draftM = byId(draft), latestM = byId(latest);
  const merged = new Map<string, ModelLike>();
  const ids = new Set([...baseM.keys(), ...draftM.keys(), ...latestM.keys()]);
  for (const id of ids) {
    const b = baseM.get(id), d = draftM.get(id), l = latestM.get(id);
    const modelLabel = `${label} 模型「${id}」`;
    if (d && l) {
      const { value, verdict } = threeWay(b, d, l);
      merged.set(id, value as ModelLike);
      if (verdict === "kept") kept.push({ label: modelLabel });
      else if (verdict === "replaced") replaced.push({ label: modelLabel });
    } else if (d && !l) {
      if (!b) { merged.set(id, d); kept.push({ label: modelLabel }); } // draft 新增
      else if (!sameJson(d, b)) replaced.push({ label: `${modelLabel}（磁盘已删除）` }); // latest 删，不复活
    } else if (!d && l) {
      if (!b) merged.set(id, l); // latest 新增
      else if (sameJson(l, b)) { /* draft 删 + latest 未改 → 保留删除 */ }
      else { merged.set(id, l); replaced.push({ label: `${modelLabel}（删除让位于磁盘修改）` }); } // 修改胜
    }
  }
  // 顺序：latest 存活条目原序 + draft 新增（不在 latest）按 draft 序。
  const ordered: ModelLike[] = [];
  for (const e of latest ?? []) if (typeof e?.id === "string" && merged.has(e.id)) ordered.push(merged.get(e.id)!);
  for (const e of draft ?? []) {
    if (typeof e?.id === "string" && merged.has(e.id) && !latestM.has(e.id)) ordered.push(merged.get(e.id)!);
  }
  // 兜底：merged 里若有既不在 latest 也不在 draft 的 id（理论不会），按 merged 序补。
  for (const [id, e] of merged) if (!ordered.some((o) => o.id === id)) ordered.push(e);
  return ordered.length > 0 ? ordered : undefined;
}

function mergeKeyedRecord(
  base: Record<string, unknown> | undefined,
  draft: Record<string, unknown> | undefined,
  latest: Record<string, unknown> | undefined,
  label: string,
  kept: ConflictChange[],
  replaced: ConflictChange[],
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(base ?? {}), ...Object.keys(draft ?? {}), ...Object.keys(latest ?? {})]);
  for (const key of keys) {
    const b = base?.[key], d = draft?.[key], l = latest?.[key];
    const entryLabel = `${label}「${key}」`;
    if (d && l) {
      const { value, verdict } = threeWay(b, d, l);
      out[key] = value;
      if (verdict === "kept") kept.push({ label: entryLabel });
      else if (verdict === "replaced") replaced.push({ label: entryLabel });
    } else if (d && !l) {
      if (!b) { out[key] = d; kept.push({ label: entryLabel }); }
      else if (!sameJson(d, b)) replaced.push({ label: `${entryLabel}（磁盘已删除）` });
    } else if (!d && l) {
      if (!b) out[key] = l;
      else if (sameJson(l, b)) { /* draft 删 + latest 未改 → 保留删除 */ }
      else { out[key] = l; replaced.push({ label: `${entryLabel}（删除让位于磁盘修改）` }); }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mergeProvider(
  base: ProviderLike | undefined,
  draft: ProviderLike,
  latest: ProviderLike,
  name: string,
  kept: ConflictChange[],
  replaced: ConflictChange[],
): ProviderLike {
  const out: ProviderLike = {};
  const label = `provider「${name}」`;
  // 标量字段逐项三方。
  for (const field of ["baseUrl", "api", "compat"] as const) {
    const { value, verdict } = threeWay(base?.[field], draft[field], latest[field]);
    if (value !== undefined) (out as Record<string, unknown>)[field] = value;
    if (verdict === "kept") kept.push({ label: `${label} ${field}` });
    else if (verdict === "replaced") replaced.push({ label: `${label} ${field}` });
  }
  // apiKey：latest 恒脱敏。draft 非空明文 = 编辑 → 保留；否则取 latest。
  if (nonEmpty(draft.apiKey)) { out.apiKey = draft.apiKey; kept.push({ label: `${label} API key` }); }
  else if (latest.apiKey !== undefined) out.apiKey = latest.apiKey;
  // headers 按键。
  const headers = mergeHeaders(base?.headers, draft.headers, latest.headers, label, kept, replaced);
  if (headers) out.headers = headers;
  // models 按 id。
  const models = mergeModels(base?.models, draft.models, latest.models, label, kept, replaced);
  if (models) out.models = models;
  // modelOverrides 按键。
  const overrides = mergeKeyedRecord(base?.modelOverrides, draft.modelOverrides, latest.modelOverrides, `${label} 覆盖`, kept, replaced);
  if (overrides) out.modelOverrides = overrides;
  return out;
}

// ── 意图旁表重建 ──────────────────────────────────────────────────────────────
function rebuildIntents(
  intents: ConflictIntents,
  merged: ConfigLike,
  latest: ConfigLike,
  latestApiKeyConfigured: Record<string, boolean>,
  dropped: ConflictChange[],
): ConflictIntents {
  const mergedProviders = merged.providers ?? {};
  const latestProviders = latest.providers ?? {};

  // headerRemovals：provider/model 仍在 merged 且该 header 键仍在 latest → 保留；否则目标已达成，静默 drop。
  const headerRemovals: HeaderRemovalLike[] = [];
  for (const removal of intents.headerRemovals) {
    const mp = mergedProviders[removal.provider];
    if (!mp) continue;
    // model 级墓碑：该 model 必须仍在 merged.models（否则墓碑无的放矢）。
    if (removal.modelId && !(mp.models ?? []).some((m) => m.id === removal.modelId)) continue;
    // 墓碑指向的键必须仍在 latest（否则磁盘已删，目标达成）。
    const lp = latestProviders[removal.provider];
    const latestHeaders = removal.modelId
      ? (lp?.models ?? []).find((m) => m.id === removal.modelId)?.headers
      : lp?.headers;
    if (removal.names.some((n) => has(latestHeaders, n))) headerRemovals.push(removal);
    // 键已不在 latest → 目标达成，drop（不算冲突）。
  }

  // apiKeyRemoved：provider 在 merged 且 latest 仍配置了 key → 保留；否则目标达成。
  const apiKeyRemoved: Record<string, true> = {};
  for (const name of Object.keys(intents.apiKeyRemoved)) {
    if (mergedProviders[name] && latestApiKeyConfigured[name] === true) apiKeyRemoved[name] = true;
  }

  // apiKeyFrom：旧名仍在 latest、新名不在 latest、新名在 merged → 保留；否则 drop + 报告。
  const apiKeyFrom: Record<string, string> = {};
  for (const [newName, oldName] of Object.entries(intents.apiKeyFrom ?? {})) {
    if (has(latestProviders, oldName) && !has(latestProviders, newName) && has(mergedProviders, newName)) {
      apiKeyFrom[newName] = oldName;
    } else {
      dropped.push({ label: `provider 改名「${oldName} → ${newName}」的凭据回取` });
    }
  }

  // modelIdFrom：provider 在 merged、新 id 在 merged.models、旧 id 仍在 latest 该 provider → 保留；否则 drop + 报告。
  const modelIdFrom = new Map<string, Map<string, string>>();
  for (const [provider, perProvider] of intents.modelIdFrom) {
    const mp = mergedProviders[provider];
    const lp = latestProviders[provider];
    if (!mp) { for (const [newId, oldId] of perProvider) dropped.push({ label: `模型改名「${oldId} → ${newId}」的 header 回取（provider「${provider}」）` }); continue; }
    const mergedIds = new Set((mp.models ?? []).map((m) => m.id));
    const latestIds = new Set((lp?.models ?? []).map((m) => m.id));
    const keptPer = new Map<string, string>();
    for (const [newId, oldId] of perProvider) {
      if (mergedIds.has(newId) && latestIds.has(oldId)) keptPer.set(newId, oldId);
      else dropped.push({ label: `模型改名「${oldId} → ${newId}」的 header 回取（provider「${provider}」）` });
    }
    if (keptPer.size > 0) modelIdFrom.set(provider, keptPer);
  }

  return {
    apiKeyFrom: Object.keys(apiKeyFrom).length > 0 ? apiKeyFrom : null,
    modelIdFrom,
    headerRemovals,
    apiKeyRemoved,
  };
}

// ── 主入口 ────────────────────────────────────────────────────────────────────
export function mergeConfigAfterConflict(args: {
  base: ConfigLike;
  draft: ConfigLike;
  latest: ConfigLike;
  intents: ConflictIntents;
  latestApiKeyConfigured?: Record<string, boolean>;
}): ConflictMergeResult {
  const { base, draft, latest, intents } = args;
  const latestApiKeyConfigured = args.latestApiKeyConfigured ?? {};
  const kept: ConflictChange[] = [];
  const replaced: ConflictChange[] = [];
  const dropped: ConflictChange[] = [];
  const baseP = base.providers ?? {}, draftP = draft.providers ?? {}, latestP = latest.providers ?? {};
  const mergedProviders: Record<string, ProviderLike> = {};
  const names = new Set([...Object.keys(baseP), ...Object.keys(draftP), ...Object.keys(latestP)]);

  for (const name of names) {
    const b = baseP[name], d = draftP[name], l = latestP[name];
    const label = `provider「${name}」`;
    if (d && l) {
      mergedProviders[name] = mergeProvider(b, d, l, name, kept, replaced);
    } else if (d && !l) {
      if (!b) { mergedProviders[name] = d; kept.push({ label }); } // draft 新增，latest 没有
      else if (!sameJson(d, b)) replaced.push({ label: `${label}（磁盘已删除）` }); // latest 删，不复活
      // draft 未改 + latest 删 → 跟随删除，无报告。
    } else if (!d && l) {
      if (!b) mergedProviders[name] = l; // latest 新增
      else if (sameJson(l, b)) { /* draft 删 + latest 未改 → 保留删除 */ }
      else { mergedProviders[name] = l; replaced.push({ label: `${label}（删除让位于磁盘修改）` }); } // 修改胜
    }
  }

  const merged: ConfigLike = { providers: mergedProviders };
  const rebuilt = rebuildIntents(intents, merged, latest, latestApiKeyConfigured, dropped);
  // freshProviderNames：merged 有、latest 没有（本次新增）。
  const freshProviderNames: Record<string, true> = {};
  for (const name of Object.keys(mergedProviders)) if (!has(latestP, name)) freshProviderNames[name] = true;

  return { merged, kept, replaced, dropped, intents: rebuilt, freshProviderNames };
}

/** banner 抑制条件（复审修正 C）：merged === latest 且 dropped 为空才不显示。 */
export function shouldShowConflictBanner(result: ConflictMergeResult, latest: ConfigLike): boolean {
  return !sameJson(result.merged, latest) || result.dropped.length > 0;
}
