"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { ProviderIcon } from "@/components/ProviderIcons";
// 左栏树的组件与两边共用的类型（`ModelEntry` / `ProviderEntry` / `Selection` / `CredentialDot`
// 只为一份定义留在这里，树那边不需要回头 import 本文件）。
import {
  ModelsConfigTree,
  type CredentialDot,
  type ModelEntry,
  type ModelOverrideEntry,
  type ProviderEntry,
  type Selection,
} from "@/components/ModelsConfigTree";
import {
  DEFAULT_PROVIDER_API,
  INPUT_CAPABILITIES,
  hasDeepseekCompat,
  preselectDiscoveredModels,
  reasoningValueFor,
  setDeepseekCompat,
  toggleInputCapability,
  withGpt5ResponsesDefaults,
  withModelIdDefaults,
} from "@/lib/models-config-model";
import {
  AdvancedSection,
  Check,
  Field,
  HeaderRowsEditor,
  NumInput,
  SectionTitle,
  SecretTextInput,
  Select,
  TextInput,
  flattenConfirmLabel,
  inputStyle,
  stableJson,
} from "@/components/ModelsConfigFields";
import { ThinkingLevelMapEditor } from "@/components/ThinkingLevelMapEditor";
import { normalizeBaseUrl } from "@/lib/base-url";
import { createBatchQueue, type BatchItemState, type BatchVerdict } from "@/lib/model-batch-test";
import { mergeConfigAfterConflict, shouldShowConflictBanner } from "@/lib/models-config-conflict-merge";
// picker 的展示过滤（精选 / 搜索可达 / 显示全部）与百炼预设。能力判定仍在
// `lib/provider-listing.ts`（API 层），这里只管摆哪些卡片、按什么顺序。
import { BAILIAN_PRESET, bailianCardMatches, filterPickerProviders } from "@/lib/provider-picker";
import { ModelWizard } from "@/components/ModelWizard";
import {
  apiKeyRemovalPayload,
  modelIdAliasPayload,
  type ModelIdAliases,
} from "@/lib/models-config-credential-draft";
import {
  addHeaderRemoval,
  blankSecretsForBaseline,
  headerRemovalPayload,
  stripEmptyHeaderValues,
  type HeaderRemoval,
  type HeaderScope,
} from "@/lib/models-config-header-draft";
// 「凭据配没配」的唯一判定（服务端脱敏/合并用的是同一个函数）。纯模块，无 SDK / 文件系统依赖。
import { isSecretConfigured } from "@/lib/models-config-secrets";
// 写盘闸门的客户端副本：footer 用它决定「现在能不能保存」。同一份规则、零 import，
// 服务端与浏览器不能有第二套口径（否则就是「按钮亮着，保存才 400」）。
import { validateModelsConfigFields } from "@/lib/models-config-validate";

// ── Types ─────────────────────────────────────────────────────────────────────

interface OAuthProvider {
  id: string;
  name: string;
  usesCallbackServer: boolean;
  loggedIn: boolean;
}

interface ApiKeyProvider {
  id: string;
  displayName: string;
  configured: boolean;
  source?: string;
  modelCount: number;
}

type OAuthLoginState =
  | { phase: "idle" }
  | { phase: "connecting" }
  | { phase: "auth"; url: string; instructions: string | null; token: string }
  | { phase: "device_code"; userCode: string; verificationUri: string; intervalSeconds: number | null; expiresInSeconds: number | null }
  | { phase: "prompt"; message: string; placeholder: string | null; token: string }
  | { phase: "select"; message: string; options: { id: string; label: string }[]; token: string }
  | { phase: "progress"; message: string }
  | { phase: "success" }
  | { phase: "error"; message: string };

interface DiscoveredModel {
  id: string;
  name: string;
  ownedBy: string;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
}

interface ModelsJson {
  providers?: Record<string, ProviderEntry>;
}

interface ModelsConfigResponse extends ModelsJson {
  /** 磁盘上哪些 provider 有 key（GET 已脱敏，只给布尔，不给任何片段）。 */
  apiKeyConfigured?: Record<string, boolean>;
  /** 磁盘上哪些 provider（或其任一 model）存了非空 headers（同理，只给布尔）。 */
  headersConfigured?: Record<string, boolean>;
  /** 只算 provider 级 headers 的布尔表（编辑器 provider 级用它，避免把 model 级的值算进来）。 */
  headersConfiguredProvider?: Record<string, boolean>;
  /** models.json 解析失败时的提示文案（服务端 PUT 会直接拒绝写盘）。 */
  configError?: string;
  /** 文件里含 `//` 注释 / 尾逗号：保存会写回标准 JSON，这些会丢（pi 本身允许）。 */
  configNotice?: string;
}

/**
 * 读取 models.json。
 *
 * 服务端已经把每个 provider 的 `apiKey`（以及 `headers` 里的值）脱敏成 `""`（凭据写-only），
 * 「有没有凭据」只能从并列的 `apiKeyConfigured` / `headersConfiguredProvider` 得知。这四个 UI 专用键
 * 必须在这里摘出来：编辑器会把整份配置原样 PUT 回去，留在 config 里就会跟着写进 models.json。
 *
 * 混合粒度的 `headersConfigured`（provider 或其任一 model 有值）**不往编辑器里传**：
 * provider 级编辑器只认真 provider 级的 `headersConfiguredProvider`，model 级由编辑器自己按
 * 「该 model 在基线里有没有 header 键」判断，两处口径各自独立。
 */
async function fetchModelsConfig(): Promise<{
  config: ModelsJson;
  apiKeyConfigured: Record<string, boolean>;
  headersConfiguredProvider: Record<string, boolean>;
  configError: string | null;
  /**
   * 文件里有 `//` 注释 / 尾逗号（pi 允许，本编辑器写回标准 JSON 时会去掉）。
   * 与 `configError` 的区别：这个只是提醒，保存是允许的。
   */
  configNotice: string | null;
  /** 并发版本号（`X-Models-Config-Revision`）；拿不到就是 `null`（下次保存不带 = 无条件写）。 */
  revision: string | null;
}> {
  const res = await fetch("/api/models-config", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as ModelsConfigResponse;
  const apiKeyConfigured = data.apiKeyConfigured ?? {};
  const headersConfiguredProvider = data.headersConfiguredProvider ?? {};
  const configError = typeof data.configError === "string" && data.configError ? data.configError : null;
  const configNotice = typeof data.configNotice === "string" && data.configNotice ? data.configNotice : null;
  const config: ModelsJson = { ...data, providers: data.providers ?? {} };
  // UI 专用键不能留在 config 里（否则会被原样 PUT 回磁盘）。
  delete (config as ModelsConfigResponse).apiKeyConfigured;
  delete (config as ModelsConfigResponse).headersConfigured;
  delete (config as ModelsConfigResponse).headersConfiguredProvider;
  delete (config as ModelsConfigResponse).configError;
  delete (config as ModelsConfigResponse).configNotice;
  // configError 单独返回：解析失败时编辑器显示空配置，但必须让用户知道「保存会被拒绝」。
  return {
    config,
    apiKeyConfigured,
    headersConfiguredProvider,
    configError,
    configNotice,
    revision: res.headers.get("X-Models-Config-Revision"),
  };
}

/**
 * 发往 `/api/models-config/test` / `/api/models-config/discover` 前去掉空的凭据值。
 *
 * 凭据是写-only：GET 回来的 `apiKey` 与 `headers` 值恒为空。空值不能当凭据发——
 * 服务端会把 `apiKey: ""` 当成「声明了但解析不出来」（`resolveConfigValueOrThrow` 直接失败），
 * 丢掉这个键才会由服务端按 provider 名从磁盘补回真值。
 */
function withoutEmptySecrets(provider: ProviderEntry): ProviderEntry {
  let stripped: ProviderEntry = { ...provider };
  if (!isSecretConfigured(provider.apiKey)) delete stripped.apiKey;
  stripped = stripEmptyHeaderValues(stripped);
  return stripped;
}

/**
 * provider 行的凭据状态点。
 *
 * 数据来自三个已有来源，不需要新请求：
 * - `apiKeyConfigured[name]`：models.json 里这个 provider 自己写了 apiKey（磁盘事实）；
 * - `/api/auth/all-providers` 的 `configured`（auth.json / 环境变量提供的 key）；
 * - `/api/auth/providers` 的 `loggedIn`（OAuth）。
 *
 * 判定：
 * - 任一为 true → 绿色；
 * - 只在其次：两边列表里查到了但都是 false → 红色（明确未配置）；
 * - 三个来源都无从判断（models.json 里的自定义 provider 名通常不在 SDK id 里）→ 不画点。
 *
 * models.json 内联 key 在 `/api/auth/all-providers` 里会被**筛掉**（源码是 models_json_key
 * 的条目有意排除），所以只看那个列表会把「models.json 有 key」误判成红点。
 *
 * 刻意不展示在线/liveness 状态：那是探测结果，不是配置事实。
 */
function credentialDot(
  name: string,
  apiKeyProviders: ApiKeyProvider[],
  oauthProviders: OAuthProvider[],
  modelsJsonKeyConfigured: boolean,
): CredentialDot {
  if (modelsJsonKeyConfigured) return "configured";
  const apiKeyEntry = apiKeyProviders.find((p) => p.id === name);
  const oauthEntry = oauthProviders.find((p) => p.id === name);
  if (!apiKeyEntry && !oauthEntry) return null;
  return apiKeyEntry?.configured || oauthEntry?.loggedIn ? "configured" : "missing";
}

type ModelTestState =
  | { phase: "idle" }
  | { phase: "testing" }
  | { phase: "success"; latencyMs?: number; status?: number; responseText?: string }
  | { phase: "error"; message: string; latencyMs?: number; status?: number; code?: string; actionHint?: string };

type DiscoverState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "success"; endpoint: string; models: DiscoveredModel[]; piModels: ModelEntry[] }
  | { phase: "error"; message: string };

const API_OPTIONS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] as const;

// ── Provider detail ───────────────────────────────────────────────────────────


function ProviderDetail({ name, provider, onChange, onRename, onDelete, apiKeyConfigured, apiKeyRemovalPending, onClearApiKey, providerHeadersConfigured, onHeaderRemoved, onOverrideHeaderRemoved, isFreshlyAdded }: {
  name: string; provider: ProviderEntry;
  onChange: (p: ProviderEntry) => void;
  /** 重命名；返回错误文案（例如重名）时不改动配置。 */
  onRename: (n: string) => string | null;
  onDelete: () => void;
  /** 磁盘上该 provider 是否已存了 apiKey（GET 已脱敏，只能知道布尔值）。 */
  apiKeyConfigured?: boolean;
  /** 用户点了 Clear：保存后删除磁盘上的 key（占位符与按钮文案都要反映这个待删状态）。 */
  apiKeyRemovalPending?: boolean;
  onClearApiKey?: () => void;
  /** 磁盘上该 provider 的 **provider 级** headers 是否有非空值（model 级不算）。 */
  providerHeadersConfigured?: boolean;
  /** 用户删掉了一条基线里的 header 行 → 交给上层记墓碑（保存时提交 `headersRemoved`）。 */
  onHeaderRemoved?: (name: string) => void;
  /** 同上，但墓碑落在 `modelOverrides[<overrideId>]` 里（`kind: "modelOverride"`）。 */
  onOverrideHeaderRemoved?: (overrideId: string, name: string) => void;
  /** 本次编辑里新加的 provider（用于提示「名字下已有旧凭据」）。 */
  isFreshlyAdded?: boolean;
}) {
  const [editingName, setEditingName] = useState(name);
  const [renameError, setRenameError] = useState<string | null>(null);
  useEffect(() => { setEditingName(name); setRenameError(null); }, [name]);
  const set = <K extends keyof ProviderEntry>(k: K, v: ProviderEntry[K]) => onChange({ ...provider, [k]: v });

  // 这里**不要**再补 `api` 的默认值。pi 的 `ProviderConfigSchema` 每个字段都是 Optional，
  // 运行时有 fallback（`provider-composer` 取 `definition.api ?? config.api ?? defaults`），
  // 下面的 Select 也用 `provider.api ?? "openai-completions"` 显示默认项。写成副作用只会：
  // ① 一打开手写的 provider（无 `api`）就让 `stableJson(config)` 偏离基线 → 立刻 dirty；
  // ② `handleCancel` 的 embedded 回滚让 dirty 永远不收敛 → 确认框每次都会弹；
  // ③ 一次「什么都没改」的保存把手写文件里「故意不写 api」的 provider 补成默认值。

  // 已有的 header 行数（GET 只脱敏值，键保留）—— 用于折叠区的摘要与默认展开。
  const headerCount = Object.keys(provider.headers ?? {}).length;

  return (
    <div className="models-config-provider-detail" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>Provider</SectionTitle>
        <button onClick={onDelete}
          style={{ padding: "3px 8px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: "#ef4444", cursor: "pointer", fontSize: 11 }}>
          Delete
        </button>
      </div>

      <Field label="Provider name">
        <TextInput value={editingName} onChange={(v) => { setEditingName(v); setRenameError(null); }} placeholder="provider-name" mono />
        {editingName !== name && editingName.trim() && (
          <div style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button onClick={() => setRenameError(onRename(editingName.trim()))}
              style={{ padding: "3px 10px", background: "var(--accent)", border: "none", borderRadius: 4, color: "#fff", cursor: "pointer", fontSize: 11 }}>
              Rename
            </button>
            {renameError && <span style={{ fontSize: 10, color: "#ef4444" }}>{renameError}</span>}
          </div>
        )}
      </Field>

      <Field label="Base URL">
        <TextInput value={provider.baseUrl ?? ""} onChange={(v) => set("baseUrl", v || undefined)}
          placeholder="https://api.example.com/v1" mono />
        {/* 提前告知：pi 合成 provider 时要求要么有 models、要么有这些字段之一，否则保存会被拒。 */}
        {!provider.baseUrl && !(provider.models?.length) && !provider.apiKey
          && !provider.headers && !provider.compat && !provider.modelOverrides && (
          <span style={{ fontSize: 10, color: "rgba(234,179,8,0.95)", marginTop: 2 }}>
            还没有 baseUrl 或模型：保存会被拒绝（pi 合成不出这个 provider）。
          </span>
        )}
      </Field>

      <Field label="API Key">
        {/* 凭据是写-only：GET 不回传 key，所以这里永远是空输入框 + 占位符。
            留空保存 = 沿用磁盘上的现值（服务端 mergeModelsConfigSecrets 负责）。 */}
        <SecretTextInput value={provider.apiKey ?? ""} onChange={(v) => set("apiKey", v)}
          placeholder={apiKeyRemovalPending
            ? "保存后删除该 key"
            : (apiKeyConfigured ? "已保存，留空保持不变" : "ENV_VAR_NAME, !shell-command, or literal key")} mono />
        <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
          Prefix with <code style={{ fontFamily: "var(--font-mono)" }}>!</code> to run a shell command, or use an env var name
        </span>
        {(apiKeyConfigured || apiKeyRemovalPending) && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>
              已保存的 key 不会回显；<strong style={{ fontWeight: 600 }}>留空不会删除已有 key</strong>（保存时沿用磁盘上的现值）。
            </span>
            {apiKeyConfigured && onClearApiKey && (
              <button type="button" onClick={onClearApiKey}
                style={{ padding: "1px 8px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: "#ef4444", cursor: "pointer", fontSize: 10 }}>
                删除已保存的 key
              </button>
            )}
          </span>
        )}
        {/* 新增的同名 provider：名字下已有磁盘凭据时保存会继续沿用，必须先说清楚，但不阻断。 */}
        {isFreshlyAdded && apiKeyConfigured && !isSecretConfigured(provider.apiKey) && (
          <span style={{ fontSize: 10, color: "rgba(234,179,8,0.95)", marginTop: 2 }}>
            该名字下已有保存的凭据，保存后会继续沿用；如需替换请直接填写新值。
          </span>
        )}
      </Field>

      <Field label="API">
        <Select value={provider.api ?? "openai-completions"} onChange={(v) => set("api", v)} options={API_OPTIONS} required />
      </Field>

      {/* 请求头：值同样是凭据（GET 脱敏成 ""），默认折叠，不把整页的视觉层级抬高。 */}
      <AdvancedSection
        label="Request headers"
        summary={headerCount ? `${headerCount} 项` : "未配置"}
        defaultOpen={headerCount > 0}
      >
        <span style={{ fontSize: 10, color: "var(--text-dim)" }}>
          额外请求头发给该 provider 的所有模型。值不回显：留空 = 沿用磁盘现值，删除整行 = 保存后移除。
        </span>
        <HeaderRowsEditor
          headers={provider.headers}
          // 空对象不留在配置里：`headers: {}` 会被当成“一次未编辑”，保存后还会被判成 dirty。
          onChange={(next) => set("headers", Object.keys(next).length > 0 ? next : undefined)}
          // 只信服务端的 provider 级布尔（`headersConfiguredProvider`）：混合粒度的
          // `headersConfigured` 会把 model 级的值算进来，导致 provider 级明明为空却显示「已保存」。
          configured={providerHeadersConfigured === true}
          onRemoved={onHeaderRemoved}
        />
      </AdvancedSection>

      {/* 模型覆盖（`providers[p].modelOverrides`）：provider 级 headers 之后的第三处 headers
          归属地，也是覆盖 API / reasoning / limits 的地方。放在这里而不是 model 详情里，
          因为它按 provider 成组、可能覆盖 `models[]` 里根本没有的模型 id。 */}
      <ModelOverridesSection
        providerName={name}
        overrides={provider.modelOverrides}
        onChange={(next) => set("modelOverrides", next)}
        onHeaderRemoved={onOverrideHeaderRemoved}
      />
    </div>
  );
}

// ── modelOverrides editor ─────────────────────────────────────────────────────

/**
 * 覆盖条目的「覆盖了哪些字段」摘要（只列存在的项）。
 *
 * 顺序固定，方便同一 provider 的多条覆盖横向比较；空条目明说「未覆盖任何字段」，
 * 免得用户以为新增一条空覆盖已经在生效。
 */
function overrideSummary(entry: ModelOverrideEntry | undefined): string {
  const parts: string[] = [];
  if (typeof entry?.api === "string" && entry.api) parts.push(`api=${entry.api}`);
  if (typeof entry?.reasoning === "boolean") parts.push(`reasoning=${entry.reasoning ? "on" : "off"}`);
  const levels = Object.keys(entry?.thinkingLevelMap ?? {}).length;
  if (levels > 0) parts.push(`${levels} 档位`);
  const limits: string[] = [];
  if (typeof entry?.contextWindow === "number") limits.push(`ctx ${entry.contextWindow}`);
  if (typeof entry?.maxTokens === "number") limits.push(`max ${entry.maxTokens}`);
  if (limits.length > 0) parts.push(limits.join(" / "));
  const headers = Object.keys(entry?.headers ?? {}).length;
  if (headers > 0) parts.push(`${headers} header`);
  return parts.length > 0 ? parts.join(" · ") : "未覆盖任何字段";
}

/** 覆盖条目里编辑器会写的字段；`undefined` = 删掉该键（回到「继承」）。 */
type OverridePatch = {
  api?: string | undefined;
  reasoning?: boolean | undefined;
  thinkingLevelMap?: Record<string, string | null> | undefined;
  contextWindow?: number | undefined;
  maxTokens?: number | undefined;
  headers?: Record<string, string> | undefined;
};

/**
 * `providers.<name>.modelOverrides` 的编辑器（provider 详情里的一个折叠区）。
 *
 * 语义（与服务端 `mergeModelOverrides` 一致）：对象簿 `modelId → 覆盖条目`，覆盖在 `models[]`
 * 与内置目录**之后**深合并，所以不会改动 `models[]`，也不要求 id 已存在于 `models[]`。
 *
 * 三条刻意的取舍：
 * - 删除整条覆盖 = 从簿里删掉这个 key（**没有**墓碑）；墓碑只用于 headers 里的单个名字，
 *   由 `onHeaderRemoved` 交给上层记 `kind: "modelOverride"`；
 * - 字段值留空 = 删掉该键（回到继承），而不是写一个空字符串 —— `headers` 的空值另有写-only 语义，
 *   完全交给 `HeaderRowsEditor`；
 * - `cost` / `compat` **不提供**：`cost` 容易与 `models[]` 的价格语义混淆（覆盖的是整块对象），
 *   `compat` 是自由形状，做成表单反而比手改 JSON 更难读。
 */
function ModelOverridesSection({ providerName, overrides, onChange, onHeaderRemoved }: {
  providerName: string;
  overrides: Record<string, ModelOverrideEntry> | undefined;
  onChange: (next: Record<string, ModelOverrideEntry> | undefined) => void;
  /** 删掉了基线里的 header 行 → 上层记 `kind: "modelOverride"` 的墓碑。 */
  onHeaderRemoved?: (overrideId: string, name: string) => void;
}) {
  const entries = Object.entries(overrides ?? {});
  // 展开展示的是哪一条（本地状态，不进配置）。
  const [openId, setOpenId] = useState<string | null>(null);
  const [draftId, setDraftId] = useState("");
  // ProviderDetail 已按 provider 名挂载成不同实例（key={name}），这里再显式清一次，
  // 免得将来去掉 key 后展开态/输入框跨 provider 串台。
  // 保存成功不会重置 `draftId`（embedded 模式下本区块不卸载）：留着半句 id 不影响数据，
  // 但看到它的人容易以为「没保存」。真需要重置时由父组件给个 resetSignal，别在这里猜。
  useEffect(() => { setOpenId(null); setDraftId(""); }, [providerName]);

  // A hand-edited `"modelOverrides": "abc"` must not be spread into index rows: saving would
  // rewrite it into an object. Show the fact and refuse to edit (same stance as `models`
  // when it is not an array).
  if (overrides !== undefined && (typeof overrides !== "object" || overrides === null || Array.isArray(overrides))) {
    return (
      <div style={{ fontSize: 11, color: "#f87171", lineHeight: 1.6 }}>
        modelOverrides 不是对象（当前是 {Array.isArray(overrides) ? "数组" : typeof overrides}），
        请在 models.json 里手改后再回来编辑；这里不会写回该字段。
      </div>
    );
  }

  const setOverride = (id: string, next: ModelOverrideEntry | undefined) => {
    const map: Record<string, ModelOverrideEntry> = { ...(overrides ?? {}) };
    if (next) map[id] = next;
    else delete map[id];
    // 空簿不留在配置里（`modelOverrides: {}` 与缺省等价，还会让保存后立刻判成 dirty）。
    onChange(Object.keys(map).length > 0 ? map : undefined);
  };

  const patchOverride = (id: string, patch: OverridePatch) => {
    const next: ModelOverrideEntry = { ...(overrides?.[id] ?? {}), ...patch };
    for (const key of Object.keys(patch) as (keyof OverridePatch)[]) {
      if (patch[key] === undefined) delete next[key];
    }
    setOverride(id, next);
  };

  const draft = draftId.trim();
  const duplicate = draft.length > 0 && Object.prototype.hasOwnProperty.call(overrides ?? {}, draft);
  const canAdd = draft.length > 0 && !duplicate;
  const addOverride = () => {
    if (!canAdd) return;
    // 空覆盖：字段全部继承（用户接着在详情里勾选要覆盖的项）。
    setOverride(draft, {});
    setDraftId("");
    setOpenId(draft);
  };
  const removeOverride = (id: string) => {
    const label = flattenConfirmLabel(id);
    if (!window.confirm(`删除模型覆盖「${label}」？\n保存后生效；models[] 与内置目录不受影响。`)) return;
    setOverride(id, undefined);
    if (openId === id) setOpenId(null);
  };

  return (
    <AdvancedSection
      // 标题本身是大写样式（“REQUEST HEADERS”），中文 + camelCase 混排时全大写很难认：
      // 整段关掉大写，保持 `modelOverrides` 的原样。
      label={<span style={{ textTransform: "none" }}>模型覆盖（modelOverrides）</span>}
      summary={entries.length > 0 ? `${entries.length} 条覆盖` : "未配置"}
      defaultOpen={entries.length > 0}
    >
      <span style={{ fontSize: 10, color: "var(--text-dim)", lineHeight: 1.5 }}>
        覆盖在 <code style={{ fontFamily: "var(--font-mono)" }}>models[]</code> 与内置目录之后应用：
        同 id 的模型条目不会被修改，只按字段深合并（未列出的字段照旧继承）。
        <br />
        <code style={{ fontFamily: "var(--font-mono)" }}>cost</code> /{" "}
        <code style={{ fontFamily: "var(--font-mono)" }}>compat</code>{" "}
        不在这里编辑（价格语义容易与 models[] 混淆、compat 自由形状做成表单更难读），需要时手改 models.json。
      </span>

      {entries.length === 0 && <span style={{ fontSize: 11, color: "var(--text-dim)" }}>还没有覆盖条目。</span>}

      {entries.map(([id, entry]) => {
        const isOpen = openId === id;
        return (
          <div key={id} style={{ border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 6px" }}>
              <button
                type="button"
                onClick={() => setOpenId(isOpen ? null : id)}
                aria-expanded={isOpen}
                title={isOpen ? "收起该覆盖" : "展开该覆盖"}
                style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 6, padding: "3px 2px", background: "none", border: "none", cursor: "pointer", textAlign: "left" }}
              >
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                  style={{ color: "var(--text-dim)", flexShrink: 0, transform: isOpen ? "rotate(90deg)" : "none", transition: "transform 0.12s" }}>
                  <polyline points="9 18 15 12 9 6" />
                </svg>
                <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{id}</span>
                <span style={{ fontSize: 10, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{overrideSummary(entry)}</span>
              </button>
              <button
                type="button"
                onClick={() => removeOverride(id)}
                title="删除该覆盖（保存后生效）"
                style={{ flexShrink: 0, padding: "2px 8px", background: "none", fontSize: 11, cursor: "pointer", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: "#ef4444" }}
              >
                删除
              </button>
            </div>

            {isOpen && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "2px 8px 10px", borderTop: "1px solid var(--border)" }}>
                <Field label="API override">
                  <Select value={entry.api ?? ""} onChange={(v) => patchOverride(id, { api: v || undefined })} options={API_OPTIONS} />
                </Field>

                {/* 取消勾选写显式 false（`reasoningValueFor`）：与 model 详情同一个口径。 */}
                <Check label="Reasoning / thinking" checked={entry.reasoning ?? false} onChange={(v) => patchOverride(id, { reasoning: reasoningValueFor(v) })} />

                <div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <SectionTitle>Thinking level map</SectionTitle>
                    {entry.thinkingLevelMap && (
                      <button
                        type="button"
                        onClick={() => patchOverride(id, { thinkingLevelMap: undefined })}
                        style={{ fontSize: 10, padding: "2px 7px", background: "none", border: "1px solid var(--border)", borderRadius: 4, color: "var(--text-dim)", cursor: "pointer" }}
                      >
                        clear all
                      </button>
                    )}
                  </div>
                  <ThinkingLevelMapEditor value={entry.thinkingLevelMap} onChange={(v) => patchOverride(id, { thinkingLevelMap: v })} />
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <Field label="Context window (tokens)">
                    <NumInput value={entry.contextWindow} min={1}
                      onChange={(v) => patchOverride(id, { contextWindow: v })} placeholder="128000" />
                  </Field>
                  <Field label="Max output tokens">
                    <NumInput value={entry.maxTokens} min={1}
                      onChange={(v) => patchOverride(id, { maxTokens: v })} placeholder="16384" />
                  </Field>
                </div>

                <div>
                  <SectionTitle>Request headers</SectionTitle>
                  <div style={{ marginTop: 8 }}>
                    <HeaderRowsEditor
                      headers={entry.headers}
                      onChange={(next) => patchOverride(id, { headers: Object.keys(next).length > 0 ? next : undefined })}
                      // 服务端的 `headersConfigured*` 是 provider 粒度的布尔，对单条覆盖不适用。
                      configured={false}
                      onRemoved={onHeaderRemoved ? (headerName) => onHeaderRemoved(id, headerName) : undefined}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* 新增：内联输入框 + 按钮（不用 window.prompt）。id 必须非空且与已有 key 不同。 */}
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <input
          value={draftId}
          onChange={(e) => setDraftId(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOverride(); } }}
          placeholder="model id（如 claude-sonnet-4-6）"
          spellCheck={false}
          autoComplete="off"
          style={{ ...inputStyle, flex: 1, minWidth: 0, fontFamily: "var(--font-mono)" }}
        />
        <button
          type="button"
          onClick={addOverride}
          disabled={!canAdd}
          style={{
            flexShrink: 0, padding: "5px 10px", background: "none", borderRadius: 4, fontSize: 11,
            border: "1px solid var(--border)", color: canAdd ? "var(--text-muted)" : "var(--text-dim)",
            cursor: canAdd ? "pointer" : "not-allowed",
          }}
        >
          + 添加覆盖
        </button>
      </div>
      {duplicate && <span style={{ fontSize: 10, color: "#ef4444" }}>已存在同名覆盖「{draft}」，换一个 id。</span>}
    </AdvancedSection>
  );
}

// ── Model detail ──────────────────────────────────────────────────────────────

function ModelDetail({
  providerName,
  provider,
  model,
  onChange,
  onDelete,
  onHeaderRemoved,
}: {
  providerName: string;
  provider: ProviderEntry;
  model: ModelEntry;
  onChange: (m: ModelEntry) => void;
  onDelete: () => void;
  /** 用户删掉了一条基线里的 model 级 header 行 → 交给上层记墓碑（带 modelId 提交）。 */
  onHeaderRemoved?: (name: string) => void;
}) {
  const [testState, setTestState] = useState<ModelTestState>({ phase: "idle" });
  const set = <K extends keyof ModelEntry>(k: K, v: ModelEntry[K]) => onChange({ ...model, [k]: v });
  // 已有的 header 行数（GET 只脱敏值，键保留）—— 用于折叠区的摘要与默认展开。
  const modelHeaderCount = Object.keys(model.headers ?? {}).length;
  // cost 编辑器已移除（用户基本用不到）：`ModelEntry.cost` 类型保留，磁盘上已有的价格
  // 经 GET→PUT 往返原样透传，`sanitizeModelsConfig()` 只在 cost 存在时归一化，不会丢数据。
  const updateModel = (next: ModelEntry) => {
    // 只有 id / name 真的变化且目标命中 GPT-5 时才补默认值，
    // 否则「改个显示名」会把用户关掉的 reasoning 重新打开
    onChange(withModelIdDefaults(model, next, provider.api ?? DEFAULT_PROVIDER_API));
  };
  const testSummary = (() => {
    if (testState.phase === "idle") return null;
    if (testState.phase === "testing") return "Testing model connection...";
    const meta = [
      testState.latencyMs !== undefined ? `${testState.latencyMs}ms` : null,
      testState.status !== undefined ? `HTTP ${testState.status}` : null,
    ].filter(Boolean);
    if (testState.phase === "success") {
      return ["Connected", ...meta, testState.responseText || null].filter(Boolean).join(" · ");
    }
    return ["Failed", ...meta, testState.message, testState.actionHint ?? null].filter(Boolean).join(" · ");
  })();

  useEffect(() => {
    setTestState({ phase: "idle" });
  }, [providerName, provider.baseUrl, provider.api, provider.apiKey, model.id, model.api]);

  const handleTest = useCallback(async () => {
    if (!model.id.trim() || testState.phase === "testing") return;
    setTestState({ phase: "testing" });
    try {
      const res = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 凭据写-only 之后 provider.apiKey / headers 值恒为空：空值不能当凭据发——
        // 服务端会把它当成「声明了但解析不出来」直接失败，丢成缺省才由服务端从磁盘补回。
        // model 级 headers 同理（脱敏后值为 ""，发出去会变成空 header）。
        body: JSON.stringify({
          providerName,
          provider: withoutEmptySecrets(provider),
          model: stripEmptyHeaderValues(model),
        }),
      });
      const d = await res.json() as {
        ok?: boolean;
        error?: string;
        latencyMs?: number;
        status?: number;
        responseText?: string;
        code?: string;
        actionHint?: string;
      };
      if (!res.ok || !d.ok) {
        setTestState({
          phase: "error",
          message: d.error ?? `HTTP ${res.status}`,
          latencyMs: d.latencyMs,
          status: d.status,
          code: d.code,
          actionHint: d.actionHint,
        });
        return;
      }
      setTestState({
        phase: "success",
        latencyMs: d.latencyMs,
        status: d.status,
        responseText: d.responseText,
      });
    } catch (e) {
      setTestState({ phase: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [model, provider, providerName, testState.phase]);

  return (
    <div className="models-config-model-detail" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>Model</SectionTitle>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {testSummary && (
            <span
              title={testSummary}
              style={{
                maxWidth: 260,
                height: 24,
                padding: "0 8px",
                border: `1px solid ${testState.phase === "error" ? "#fecaca" : testState.phase === "success" ? "#bbf7d0" : "var(--border)"}`,
                borderRadius: 4,
                background: testState.phase === "error" ? "#fee2e2" : testState.phase === "success" ? "#dcfce7" : "#e5e7eb",
                color: "#111827",
                fontSize: 11,
                display: "inline-flex",
                alignItems: "center",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                boxSizing: "border-box",
              }}
            >
              {testSummary}
            </span>
          )}
          <button
            onClick={handleTest}
            disabled={!model.id.trim() || testState.phase === "testing"}
            title="Test model connection"
            style={{
              height: 24,
              padding: "0 8px",
              background: testState.phase === "success" ? "#16a34a" : "none",
              border: `1px solid ${testState.phase === "success" ? "#16a34a" : "var(--border)"}`,
              borderRadius: 4,
              color: testState.phase === "success" ? "#fff" : (!model.id.trim() || testState.phase === "testing") ? "var(--text-dim)" : "var(--text-muted)",
              cursor: (!model.id.trim() || testState.phase === "testing") ? "not-allowed" : "pointer",
              fontSize: 11,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              boxSizing: "border-box",
              gap: 5,
            }}
          >
            {testState.phase === "success" && (
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            {testState.phase === "testing" ? "Testing…" : testState.phase === "success" ? "OK" : "Test"}
          </button>
          <button onClick={onDelete}
            style={{ height: 24, padding: "0 8px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: "#ef4444", cursor: "pointer", fontSize: 11, boxSizing: "border-box" }}>
            Remove
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="ID *"><TextInput value={model.id} onChange={(v) => updateModel({ ...model, id: v })} placeholder="model-id" mono /></Field>
        <Field label="Name"><TextInput value={model.name ?? ""} onChange={(v) => updateModel({ ...model, name: v || undefined })} placeholder="Display name" /></Field>
      </div>

      <Field label="API override">
        <Select value={model.api ?? ""} onChange={(v) => set("api", v || undefined)} options={API_OPTIONS} />
      </Field>

      {/* 模型级 headers（models.json 的 model 条目自带 `headers`）：只对这个模型生效，
          不要写到 provider 上；默认折叠，不拆坏现有表单节奏。 */}
      <AdvancedSection
        label="Request headers"
        summary={modelHeaderCount ? `${modelHeaderCount} 项` : "未配置"}
        defaultOpen={modelHeaderCount > 0}
      >
        <span style={{ fontSize: 10, color: "var(--text-dim)" }}>
          仅对该模型生效（写在 models.json 的 model 条目里）。值不回显：留空 = 沿用磁盘现值，删除整行 = 保存后移除。
        </span>
        <HeaderRowsEditor
          headers={model.headers}
          onChange={(next) => set("headers", Object.keys(next).length > 0 ? next : undefined)}
          // model 级没有单独的 headersConfigured 位：磁盘事实由编辑器自己从“挂载时就存在的
          // header 键”判断（GET 保留键、只把值脱敏成 ""）。
          configured={false}
          onRemoved={onHeaderRemoved}
        />
      </AdvancedSection>

      <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
        {/* 取消勾选写入显式 false（reasoningValueFor）：GPT-5 默认值只在未设置时补全，
            不能把用户关掉的 reasoning 打回 true。 */}
        <Check label="Reasoning / thinking" checked={model.reasoning ?? false} onChange={(v) => set("reasoning", reasoningValueFor(v))} />
      </div>

      <Field label="Input capabilities">
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {INPUT_CAPABILITIES.map((cap) => (
            <Check
              key={cap}
              label={cap}
              checked={cap === "text" || (model.input?.includes(cap) ?? false)}
              // text 是模型必填能力：取消勾选时自动勾回，不写脏数据；未知的 input 值由 toggleInputCapability 保留。
              // 复选框只有 SDK 枚举内的值（text / image）：手写文件里的 pdf / audio 在这里不可勾选，
              // 保存时由 `sanitizeModelsConfig()` 收敛掉（否则整份 models.json 会被 pi 判为无效）。
              onChange={(v) => { if (cap === "text") return; set("input", toggleInputCapability(model.input, cap, v)); }}
            />
          ))}
        </div>
      </Field>

      {model.reasoning && (
        <>
          {/* pi 1.8 的 detectCompat() 按 provider id / baseUrl 自动识别 deepseek.com / moonshot / z.ai，
              官方端点勾不勾结果相同；这个开关只服务「中转 / 自定义 URL 挂 DeepSeek 系模型」。
              因此降级进 Advanced：默认收起，已启用时展开，附一句何时才需要。 */}
          <AdvancedSection
            label="DeepSeek thinking compat"
            summary={hasDeepseekCompat(model) ? "已启用" : "未启用"}
            defaultOpen={hasDeepseekCompat(model)}
          >
            <span style={{ fontSize: 10, color: "var(--text-dim)" }}>
              官方 deepseek.com / moonshot / z.ai 端点 pi 已自动识别，无需启用。
              仅当通过中转 / 自定义 Base URL 使用 DeepSeek 系模型（reasoning_content 格式）时才需要勾选。
            </span>
            <Check
              label="启用 reasoning_content 兼容"
              checked={hasDeepseekCompat(model)}
              onChange={(v) => onChange(setDeepseekCompat(model, v))}
            />
          </AdvancedSection>
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <SectionTitle>Thinking level map</SectionTitle>
              {model.thinkingLevelMap && (
                <button
                  onClick={() => set("thinkingLevelMap", undefined)}
                  style={{ fontSize: 10, padding: "2px 7px", background: "none", border: "1px solid var(--border)", borderRadius: 4, color: "var(--text-dim)", cursor: "pointer" }}
                >
                  clear all
                </button>
              )}
            </div>
            <ThinkingLevelMapEditor
              value={model.thinkingLevelMap}
              onChange={(v) => set("thinkingLevelMap", v)}
            />
          </div>
        </>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="Context window (tokens)">
          <NumInput value={model.contextWindow} min={1}
            onChange={(v) => set("contextWindow", v)} placeholder="128000" />
        </Field>
        <Field label="Max output tokens">
          <NumInput value={model.maxTokens} min={1}
            onChange={(v) => set("maxTokens", v)} placeholder="16384" />
        </Field>
      </div>
    </div>
  );
}

// ── OAuth detail ──────────────────────────────────────────────────────────────

function OAuthDetail({ provider, onRefresh }: { provider: OAuthProvider; onRefresh: () => void }) {
  const [loginState, setLoginState] = useState<OAuthLoginState>({ phase: "idle" });
  const [inputValue, setInputValue] = useState("");
  const eventSourceRef = useRef<EventSource | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (loginState.phase === "auth" || loginState.phase === "prompt") {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [loginState.phase]);

  // Reset state when provider changes
  useEffect(() => {
    setLoginState({ phase: "idle" });
    setInputValue("");
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
  }, [provider.id]);

  useEffect(() => {
    return () => { eventSourceRef.current?.close(); };
  }, []);

  const handleLogin = useCallback(() => {
    eventSourceRef.current?.close();
    setLoginState({ phase: "connecting" });
    setInputValue("");

    const es = new EventSource(`/api/auth/login/${encodeURIComponent(provider.id)}`);
    eventSourceRef.current = es;

    es.onmessage = (e) => {
      const data = JSON.parse(e.data) as {
        type: string; url?: string; instructions?: string | null;
        token?: string; message?: string; placeholder?: string | null;
        userCode?: string; verificationUri?: string; intervalSeconds?: number | null; expiresInSeconds?: number | null;
        options?: { id: string; label: string }[];
      };
      if (data.type === "auth") {
        setLoginState({ phase: "auth", url: data.url!, instructions: data.instructions ?? null, token: data.token! });
        window.open(data.url!, "_blank", "noopener,noreferrer");
      } else if (data.type === "device_code") {
        setLoginState({
          phase: "device_code",
          userCode: data.userCode!,
          verificationUri: data.verificationUri!,
          intervalSeconds: data.intervalSeconds ?? null,
          expiresInSeconds: data.expiresInSeconds ?? null,
        });
        window.open(data.verificationUri!, "_blank", "noopener,noreferrer");
      } else if (data.type === "prompt_request") {
        setLoginState({ phase: "prompt", message: data.message!, placeholder: data.placeholder ?? null, token: data.token! });
      } else if (data.type === "select_request") {
        setLoginState({ phase: "select", message: data.message!, options: data.options ?? [], token: data.token! });
      } else if (data.type === "progress") {
        setLoginState({ phase: "progress", message: data.message! });
      } else if (data.type === "success") {
        es.close();
        setLoginState({ phase: "success" });
        onRefresh();
      } else if (data.type === "error") {
        es.close();
        setLoginState({ phase: "error", message: data.message! });
      } else if (data.type === "cancelled") {
        es.close();
        setLoginState({ phase: "idle" });
      }
    };
    es.onerror = () => {
      es.close();
      setLoginState((prev) => prev.phase === "success" ? prev : { phase: "error", message: "Connection lost" });
    };
  }, [provider.id, onRefresh]);

  const handleLogout = useCallback(async () => {
    await fetch(`/api/auth/logout/${encodeURIComponent(provider.id)}`, { method: "POST" });
    setLoginState({ phase: "idle" });
    onRefresh();
  }, [provider.id, onRefresh]);

  const submitCode = useCallback(async (token: string, code: string) => {
    if (!code.trim()) return;
    setLoginState({ phase: "progress", message: "Verifying…" });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: code.trim() }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? `Server error ${res.status}` });
        return;
      }
      setInputValue("");
      // Success path: SSE stream will emit "success" and update state
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : "Network error" });
    }
  }, [provider.id]);

  const submitSelection = useCallback(async (token: string, value: string) => {
    setLoginState({ phase: "progress", message: "Continuing…" });
    try {
      const res = await fetch(`/api/auth/login/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, code: value }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string };
        setLoginState({ phase: "error", message: d.error ?? `Server error ${res.status}` });
      }
    } catch (e) {
      setLoginState({ phase: "error", message: e instanceof Error ? e.message : "Network error" });
    }
  }, [provider.id]);

  const isWorking = loginState.phase === "connecting" || loginState.phase === "progress" ||
    loginState.phase === "auth" || loginState.phase === "device_code" ||
    loginState.phase === "prompt" || loginState.phase === "select";

  return (
    <div className="models-config-subscription-detail" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>Subscription</SectionTitle>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: provider.loggedIn ? "#4ade80" : "var(--border)", display: "inline-block" }} />
          <span style={{ fontSize: 11, color: provider.loggedIn ? "#4ade80" : "var(--text-dim)" }}>
            {provider.loggedIn ? "connected" : "not connected"}
          </span>
        </div>
      </div>

      {/* Status */}
      <div style={{ minHeight: 48 }}>
        {loginState.phase === "idle" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
            {provider.loggedIn ? "Already connected. You can re-login or disconnect." : `Connect your ${provider.name} account.`}
          </p>
        )}
        {loginState.phase === "connecting" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>Opening browser…</p>
        )}
        {loginState.phase === "select" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {loginState.message}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {loginState.options.map((option) => (
                <button
                  key={option.id}
                  onClick={() => submitSelection(loginState.token, option.id)}
                  style={{ padding: "6px 9px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", cursor: "pointer", fontSize: 12, textAlign: "left" }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {(loginState.phase === "auth" || loginState.phase === "prompt") && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              {loginState.phase === "auth"
                ? "Complete sign-in in the browser, then copy the redirect URL from the address bar and paste it below."
                : loginState.message}
            </p>
            {loginState.phase === "auth" && (
              <p style={{ margin: 0, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
                If the browser window did not open,{" "}
                <a href={loginState.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                  click here to open the login page
                </a>
                .
              </p>
            )}
            <div style={{ display: "flex", gap: 6 }}>
              <input
                ref={inputRef}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") submitCode(loginState.token, inputValue); }}
                placeholder={loginState.phase === "auth" ? "http://localhost:1455/auth/callback?code=…" : (loginState.placeholder ?? "Enter value…")}
                style={{ flex: 1, padding: "6px 9px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", fontSize: 12, outline: "none", fontFamily: "var(--font-mono)", boxSizing: "border-box" }}
              />
              <button
                onClick={() => submitCode(loginState.token, inputValue)}
                disabled={!inputValue.trim()}
                style={{ padding: "6px 12px", background: inputValue.trim() ? "var(--accent)" : "var(--bg-panel)", border: "none", borderRadius: 5, color: inputValue.trim() ? "#fff" : "var(--text-dim)", cursor: inputValue.trim() ? "pointer" : "not-allowed", fontSize: 12, fontWeight: 600, flexShrink: 0 }}
              >
                Submit
              </button>
            </div>
          </div>
        )}
        {loginState.phase === "device_code" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
              Open the verification page and enter this code:
            </p>
            <div style={{ padding: "8px 10px", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text)", fontSize: 16, fontWeight: 700, fontFamily: "var(--font-mono)", letterSpacing: 0 }}>
              {loginState.userCode}
            </div>
            <p style={{ margin: 0, fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
              <a href={loginState.verificationUri} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)", wordBreak: "break-all" }}>
                {loginState.verificationUri}
              </a>
              {loginState.expiresInSeconds ? ` Expires in ${Math.ceil(loginState.expiresInSeconds / 60)} minutes.` : ""}
            </p>
          </div>
        )}
        {loginState.phase === "progress" && (
          <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>{loginState.message}</p>
        )}
        {loginState.phase === "success" && (
          <p style={{ margin: 0, fontSize: 12, color: "#4ade80" }}>Connected successfully.</p>
        )}
        {loginState.phase === "error" && (
          <p style={{ margin: 0, fontSize: 12, color: "#f87171" }}>{loginState.message}</p>
        )}
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: 8 }}>
        {isWorking ? (
          <button
            onClick={() => { eventSourceRef.current?.close(); setLoginState({ phase: "idle" }); }}
            style={{ padding: "5px 12px", background: "none", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
          >
            Cancel
          </button>
        ) : (
          <>
            <button
              onClick={handleLogin}
              style={{ padding: "5px 14px", background: "var(--accent)", border: "none", borderRadius: 5, color: "#fff", cursor: "pointer", fontSize: 12, fontWeight: 600 }}
            >
              {provider.loggedIn ? "Re-login" : "Login"}
            </button>
            {provider.loggedIn && (
              <button
                onClick={handleLogout}
                style={{ padding: "5px 12px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 5, color: "#ef4444", cursor: "pointer", fontSize: 12 }}
              >
                Disconnect
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── API Key detail ────────────────────────────────────────────────────────────

function ApiKeyDetail({ provider, onRefresh }: { provider: ApiKeyProvider; onRefresh: () => void }) {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);

  // Reset state when provider changes
  useEffect(() => {
    setApiKey("");
    setError(null);
    setSavedOk(false);
  }, [provider.id]);

  const handleSave = useCallback(async () => {
    if (!apiKey.trim()) return;
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) {
        setError(d.error ?? `HTTP ${res.status}`);
      } else {
        setApiKey("");
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
        onRefresh();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }, [apiKey, provider.id, onRefresh]);

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) setError(d.error ?? `HTTP ${res.status}`);
      else onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setRemoving(false);
    }
  }, [provider.id, onRefresh]);

  return (
    <div className="models-config-apikey-detail" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>API Key</SectionTitle>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: provider.configured ? "#4ade80" : "var(--border)", display: "inline-block" }} />
          <span style={{ fontSize: 11, color: provider.configured ? "#4ade80" : "var(--text-dim)" }}>
            {provider.configured ? "configured" : "not configured"}
          </span>
        </div>
      </div>

      <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5 }}>
        {provider.configured
          ? `API key is stored. Enter a new key below to replace it, or disconnect to remove it.`
          : `Enter your ${provider.displayName} API key to enable ${provider.modelCount} model${provider.modelCount !== 1 ? "s" : ""}.`}
      </p>

      <Field label="API Key">
        <div style={{ display: "flex", gap: 6 }}>
          <SecretTextInput
            value={apiKey}
            onChange={setApiKey}
            onKeyDown={(e) => { if (e.key === "Enter" && apiKey.trim()) handleSave(); }}
            placeholder={provider.configured ? "Enter new key to replace…" : "sk-…"}
            style={{ flex: 1 }}
            autoComplete="off"
            spellCheck={false}
            mono
          />
          <button
            onClick={handleSave}
            disabled={saving || !apiKey.trim() || savedOk}
            style={{
              padding: "6px 12px",
              background: savedOk ? "#16a34a" : apiKey.trim() ? "var(--accent)" : "var(--bg-panel)",
              border: "none", borderRadius: 5,
              color: (apiKey.trim() || savedOk) ? "#fff" : "var(--text-dim)",
              cursor: (saving || !apiKey.trim() || savedOk) ? "not-allowed" : "pointer",
              fontSize: 12, fontWeight: 600, flexShrink: 0,
              display: "flex", alignItems: "center", gap: 5,
            }}
          >
            {savedOk && (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            {savedOk ? "Saved" : saving ? "Saving…" : "Save"}
          </button>
        </div>
      </Field>

      {error && <p style={{ margin: 0, fontSize: 12, color: "#f87171" }}>{error}</p>}

      {provider.configured && (
        <button
          onClick={handleRemove}
          disabled={removing}
          style={{
            alignSelf: "flex-start", padding: "5px 12px",
            background: "none", border: "1px solid rgba(239,68,68,0.3)",
            borderRadius: 5, color: "#ef4444",
            cursor: removing ? "not-allowed" : "pointer", fontSize: 12,
          }}
        >
          {removing ? "Removing…" : "Disconnect"}
        </button>
      )}
    </div>
  );
}

// ── Add provider picker ───────────────────────────────────────────────────────

interface AddProviderPickerProps {
  apiKeyProviders: ApiKeyProvider[];
  onSelectApiKey: (id: string) => void;
  /** 打开添加模型向导；presetId 缺省为完全自定义，百炼卡传 "bailian"。 */
  onOpenWizard: (presetId?: string) => void;
  onDiscover: () => void;
  onClose: () => void;
}

function AddProviderPicker({
  apiKeyProviders,
  onSelectApiKey, onOpenWizard, onDiscover, onClose,
}: AddProviderPickerProps) {
  const [search, setSearch] = useState("");
  // 「显示全部」：默认只摆精选（FEATURED_PROVIDER_IDS），长尾靠搜索或这个开关触达。
  // OAuth 订阅行已整体移除（产品决策）；已登录的凭据仍在左树里可见/可登出。
  const [showAll, setShowAll] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setTimeout(() => inputRef.current?.focus(), 30); }, []);

  const q = search.trim().toLowerCase();

  // picker 只列未配置的 provider；已配置的在左树里管理（凭据可见/可删的底线不变）。
  const unconfigured = apiKeyProviders.filter((p) => !p.configured);
  const availableApiKey = filterPickerProviders(unconfigured, { query: search, showAll });
  const hiddenCount = unconfigured.length - filterPickerProviders(unconfigured).length;
  const showCustom = !q || "custom".includes(q) || "wizard".includes(q) || q.includes("向导") || "openai-compatible".includes(q) || "anthropic-compatible".includes(q);
  const showBailian = bailianCardMatches(search);
  const showDiscover = !q || "discover".includes(q) || "base url".includes(q) || "model import".includes(q);

  const totalCount = availableApiKey.length + (showCustom ? 1 : 0) + (showBailian ? 1 : 0) + (showDiscover ? 1 : 0);

  const cardStyle: React.CSSProperties = {
    display: "flex", flexDirection: "row", alignItems: "center", gap: 8,
    padding: "10px 12px",
    background: "var(--bg-panel)",
    border: "1px solid var(--border)",
    borderRadius: 7,
    boxSizing: "border-box",
    cursor: "pointer",
    minWidth: 0,
    textAlign: "left",
    transition: "border-color 0.12s, background 0.12s",
    width: "100%",
  };



  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 1100, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div style={{ width: 820, maxWidth: "calc(100vw - 32px)", maxHeight: "min(72vh, calc(100vh - 32px))", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, display: "flex", flexDirection: "column", boxShadow: "0 8px 32px rgba(0,0,0,0.22)", overflow: "hidden" }}>
        {/* Search */}
        <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)", flexShrink: 0, display: "flex", alignItems: "center", gap: 8 }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)", flexShrink: 0 }}>
            <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
            placeholder="Search providers…"
            style={{ flex: 1, background: "none", border: "none", outline: "none", color: "var(--text)", fontSize: 13, boxSizing: "border-box" }}
          />
          {/* 搜索时隐藏：搜索本来就在全量里匹配，开关没有意义。 */}
          {!q && (showAll || hiddenCount > 0) && (
            <button
              onClick={() => setShowAll((v) => !v)}
              style={{ flexShrink: 0, padding: "2px 8px", background: "none", border: "1px solid var(--border)", borderRadius: 4, color: "var(--text-muted)", cursor: "pointer", fontSize: 11, whiteSpace: "nowrap" }}
            >
              {showAll ? "只看精选" : `显示全部 ${unconfigured.length}`}
            </button>
          )}
        </div>

        {/* Card grid */}
        <div style={{ flex: 1, overflowY: "auto", padding: 14 }}>
          {totalCount === 0 ? (
            <div style={{ padding: "20px 0", fontSize: 12, color: "var(--text-dim)", textAlign: "center" }}>No providers match</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", gap: 8 }}>
              {showCustom && (
                <div style={{ gridColumn: "1 / -1", fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>Custom</div>
              )}
              {showCustom && (
                <button
                  onClick={() => { onOpenWizard(); onClose(); }}
                  style={cardStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>添加模型向导</div>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>预设端点 / 任意格式 · 批量模型 · 能力校验</div>
                  </div>
                  <span style={{ width: 26, height: 26, borderRadius: 5, background: "var(--bg-hover)", border: "1px dashed var(--border)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)" }}>
                      <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </span>
                </button>
              )}
              {showBailian && (
                <button
                  onClick={() => { onOpenWizard(BAILIAN_PRESET.providerName); onClose(); }}
                  style={cardStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>百炼 · 阿里云 DashScope</div>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>OpenAI 兼容 · 预设 Base URL，填 key 后探测导入</div>
                  </div>
                  <ProviderIcon id="qwen" size={28} />
                </button>
              )}
              {showDiscover && (
                <button
                  onClick={() => { onDiscover(); onClose(); }}
                  style={cardStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Discover models from Base URL</div>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>OpenAI-compatible / Ollama catalog</div>
                  </div>
                  <span style={{ width: 26, height: 26, borderRadius: 5, background: "var(--bg-hover)", border: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-muted)" }}>
                      <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                  </span>
                </button>
              )}

              {availableApiKey.length > 0 && (
                <div style={{ gridColumn: "1 / -1", paddingTop: (showCustom || showBailian || showDiscover) ? 6 : 0, fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>API Key</div>
              )}
              {availableApiKey.map((p) => (
                <button key={p.id} onClick={() => { onSelectApiKey(p.id); onClose(); }}
                  style={cardStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.displayName}</div>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>{p.modelCount} models</div>
                  </div>
                  <ProviderIcon id={p.id} size={28} />
                </button>
              ))}

            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Discover models from Base URL ─────────────────────────────────────────────

function DiscoverModelsDialog({
  existingProviders,
  onImport,
  onClose,
}: {
  existingProviders: Record<string, ProviderEntry>;
  onImport: (providerName: string, provider: ProviderEntry, selectedCount: number) => void;
  onClose: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [providerName, setProviderName] = useState("custom-provider");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [state, setState] = useState<DiscoverState>({ phase: "idle" });

  // 「校验所选（可选）」：与向导共用 lib/model-batch-test 队列（并发 2 / 可取消）。
  // **不阻塞导入**：校验是建议性的，Import 行为与不跑校验时完全一致。
  // ctx 用 ref 读最新值（声明在派生值之前，赋值在之后），队列只创建一次。
  const [tests, setTests] = useState<Record<string, BatchItemState>>({});
  const discoverCtxRef = useRef<{ baseUrl: string; apiKey: string; targetProviderName: string; existingTarget: ProviderEntry | undefined; piModels: ModelEntry[] }>({ baseUrl: "", apiKey: "", targetProviderName: "", existingTarget: undefined, piModels: [] });
  const queue = useMemo(() => createBatchQueue({
    concurrency: 2,
    onChange: setTests,
    run: async (id, signal): Promise<BatchVerdict> => {
      const ctx = discoverCtxRef.current;
      const model = ctx.piModels.find((m) => m.id === id);
      if (!model) return { phase: "fail", message: "Model removed" };
      const provider: ProviderEntry = {
        ...(ctx.existingTarget ?? {}),
        baseUrl: normalizeBaseUrl(ctx.baseUrl),
        api: ctx.existingTarget?.api ?? DEFAULT_PROVIDER_API,
        ...(ctx.apiKey.trim() ? { apiKey: ctx.apiKey.trim() } : {}),
      };
      try {
        const res = await fetch("/api/models-config/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerName: ctx.targetProviderName, provider: withoutEmptySecrets(provider), model: stripEmptyHeaderValues(model) }),
          signal,
        });
        const d = await res.json() as { ok?: boolean; error?: string; latencyMs?: number; status?: number; code?: string; actionHint?: string };
        return res.ok && d.ok
          ? { phase: "pass", latencyMs: d.latencyMs, status: d.status }
          : { phase: "fail", message: d.error ?? `HTTP ${res.status}`, code: d.code, actionHint: d.actionHint, latencyMs: d.latencyMs, status: d.status };
      } catch (e) {
        return { phase: "fail", message: e instanceof Error ? e.message : String(e) };
      }
    },
  }), []);
  useEffect(() => () => queue.abort(), [queue]);
  const closeDiscover = useCallback(() => { queue.reset(); onClose(); }, [queue, onClose]);

  const discover = useCallback(async () => {
    const trimmedBaseUrl = baseUrl.trim();
    if (!trimmedBaseUrl || state.phase === "loading") return;
    setState({ phase: "loading" });
    queue.reset(); // 新目录作废旧测试结果（同时中止在飞）
    try {
      const res = await fetch("/api/models-config/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: trimmedBaseUrl, apiKey, provider: providerName, enrich: false }),
      });
      const d = await res.json() as {
        ok?: boolean;
        error?: string;
        endpoint?: string;
        models?: DiscoveredModel[];
        piModels?: ModelEntry[];
      };
      if (!res.ok || !d.ok || !d.models || !d.piModels || !d.endpoint) {
        setState({ phase: "error", message: d.error ?? `HTTP ${res.status}` });
        return;
      }
      setState({ phase: "success", endpoint: d.endpoint, models: d.models, piModels: d.piModels });
      // 只默认勾选目标 provider 里还没有的 id：已存在的模型导入时会被按 id 跳过，
      // 全勾会让「N selected」与实际新增条数对不上。
      const target = Object.entries(existingProviders).find(([, provider]) =>
        normalizeBaseUrl(provider.baseUrl ?? "") === normalizeBaseUrl(trimmedBaseUrl)
      )?.[0] ?? providerName.trim();
      setSelected(preselectDiscoveredModels(
        d.piModels.map((m) => m.id),
        (existingProviders[target]?.models ?? []).map((m) => m.id),
      ));
    } catch (error) {
      setState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [apiKey, baseUrl, existingProviders, providerName, state.phase, queue]);

  const success = state.phase === "success" ? state : null;
  const selectedCount = selected.size;
  // 导入目标：按 baseUrl 命中已有 provider 时写进那一个，否则按输入的名字新建。
  // 结果同时用于默认勾选、footer 文案与 Import 按钮的可用性。
  const targetProviderName = Object.entries(existingProviders).find(([, provider]) =>
    normalizeBaseUrl(provider.baseUrl ?? "") === normalizeBaseUrl(baseUrl)
  )?.[0] ?? providerName.trim();
  const existingTarget = existingProviders[targetProviderName];
  const existingIds = new Set((existingTarget?.models ?? []).map((model) => model.id));
  const newCount = success ? success.piModels.filter((model) => !existingIds.has(model.id)).length : 0;
  const selectedNewCount = success
    ? success.piModels.filter((model) => selected.has(model.id) && !existingIds.has(model.id)).length
    : 0;
  const canImport = Boolean(success && providerName.trim() && selectedNewCount > 0);

  discoverCtxRef.current = { baseUrl, apiKey, targetProviderName, existingTarget, piModels: success?.piModels ?? [] };
  const discoverTesting = Object.values(tests).some((t) => t.phase === "testing" || t.phase === "pending");

  const importSelected = () => {
    if (!success || !canImport) return;
    const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
    const trimmedApiKey = apiKey.trim();
    // 只按 baseUrl 认「同一个端点」：apiKey 在 UI 里已经脱敏成常量空串（无区分能力），
    // 继续比较它等于永不命中，会为同一个端点建出重复 provider。
    // 同一 baseUrl 命中多个时取第一个（Object.entries 顺序 = models.json 键序）。
    const matched = Object.entries(existingProviders).find(([, provider]) =>
      normalizeBaseUrl(provider.baseUrl ?? "") === normalizedBaseUrl
    );
    const name = matched?.[0] ?? providerName.trim();
    const existingProvider = existingProviders[name];
    const byId = new Map((existingProvider?.models ?? []).map((model) => [model.id, model]));
    const providerApi = existingProvider?.api ?? DEFAULT_PROVIDER_API;
    let addedCount = 0;
    for (const model of success.piModels) {
      if (selected.has(model.id) && !byId.has(model.id)) {
        byId.set(model.id, withGpt5ResponsesDefaults(model, providerApi));
        addedCount += 1;
      }
    }
    onImport(name, {
      ...(existingProvider ?? {}),
      baseUrl: normalizedBaseUrl,
      api: providerApi,
      ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
      models: Array.from(byId.values()),
    }, addedCount);
    closeDiscover();
  };

  const toggleAll = () => {
    if (!success) return;
    // 全选只针对**会真的新增**的条数：已存在的模型导入时会被跳过，把它们算进「已全选」
    // 会让按钮状态与实际写入条数不一致。
    if (selectedNewCount >= newCount) {
      setSelected(new Set());
      return;
    }
    setSelected(preselectDiscoveredModels(success.piModels.map((model) => model.id), [...existingIds]));
  };

  const toggleModel = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 1100, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) closeDiscover(); }}
    >
      <div style={{ width: 880, maxWidth: "calc(100vw - 32px)", height: "min(78vh, calc(100vh - 32px))", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, display: "flex", flexDirection: "column", boxShadow: "0 8px 32px rgba(0,0,0,0.22)", overflow: "hidden" }}>
        <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Discover models</div>
            <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 2 }}>Fetch model catalog from a Base URL and import selected models.</div>
          </div>
          <button onClick={closeDiscover} style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "2px 6px" }}>×</button>
        </div>

        <div style={{ padding: 16, borderBottom: "1px solid var(--border)", display: "grid", gridTemplateColumns: "1.4fr 1fr 0.9fr auto", gap: 10, alignItems: "end", flexShrink: 0 }}>
          <Field label="Base URL">
            <TextInput value={baseUrl} onChange={setBaseUrl} placeholder="https://api.example.com" mono />
          </Field>
          <Field label="API Key">
            <SecretTextInput value={apiKey} onChange={setApiKey} placeholder="optional for local providers" mono />
          </Field>
          <Field label="Provider name">
            <TextInput value={providerName} onChange={setProviderName} placeholder="provider-name" mono />
          </Field>
          <button
            onClick={discover}
            disabled={!baseUrl.trim() || state.phase === "loading"}
            style={{
              height: 31,
              padding: "0 14px",
              background: baseUrl.trim() && state.phase !== "loading" ? "var(--accent)" : "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 5,
              color: baseUrl.trim() && state.phase !== "loading" ? "#fff" : "var(--text-dim)",
              cursor: baseUrl.trim() && state.phase !== "loading" ? "pointer" : "not-allowed",
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            {state.phase === "loading" ? "Fetching..." : "Fetch models"}
          </button>
        </div>

        <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
          {state.phase === "idle" && (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 13 }}>
              Enter a Base URL to discover available models.
            </div>
          )}
          {state.phase === "loading" && (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
              Fetching model catalog...
            </div>
          )}
          {state.phase === "error" && (
            <div style={{ padding: 18, color: "#f87171", fontSize: 12, lineHeight: 1.6 }}>
              {state.message}
            </div>
          )}
          {success && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 16px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
                <span style={{ fontSize: 11, color: "var(--text-dim)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {success.piModels.length} models from {success.endpoint}
                </span>
                <button
                  onClick={toggleAll}
                  style={{ padding: "2px 8px", fontSize: 11, background: "var(--bg-hover)", border: "1px solid var(--border)", borderRadius: 5, color: "var(--text-muted)", cursor: "pointer" }}
                >
                  {selected.size === success.piModels.length ? "Clear" : "Select all"}
                </button>
                <button
                  onClick={() => queue.start([...selected], { keepPass: true })}
                  disabled={selected.size === 0 || discoverTesting}
                  title="对已勾选模型逐个调用连接测试（真实请求）；不影响导入"
                  style={{ padding: "2px 8px", fontSize: 11, background: "var(--bg-hover)", border: "1px solid var(--border)", borderRadius: 5, color: selected.size === 0 || discoverTesting ? "var(--text-dim)" : "var(--text-muted)", cursor: selected.size === 0 || discoverTesting ? "default" : "pointer", whiteSpace: "nowrap" }}
                >
                  {discoverTesting ? "校验中…" : "校验所选（可选）"}
                </button>
              </div>
              <div style={{ flex: 1, overflow: "auto" }}>
                {success.piModels.map((model, index) => {
                  const remote = success.models[index];
                  const checked = selected.has(model.id);
                  const t = tests[model.id];
                  const testLabel = !t ? null
                    : t.phase === "pass" ? "✓ 通过"
                      : t.phase === "fail" ? "✗ 失败"
                        : t.phase === "testing" ? "测试中…"
                          : t.phase === "pending" ? "排队中" : "已取消";
                  const testColor = t?.phase === "pass" ? "#16a34a" : t?.phase === "fail" ? "#ef4444" : "var(--text-dim)";
                  const testTitle = t?.phase === "fail" ? [t.message, t.actionHint].filter(Boolean).join(" — ") : undefined;
                  return (
                    <label
                      key={model.id}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "24px minmax(0, 1fr) 90px 90px 90px 70px",
                        gap: 10,
                        alignItems: "center",
                        padding: "8px 16px",
                        borderBottom: "1px solid rgba(127,127,127,0.12)",
                        background: checked ? "var(--bg-subtle)" : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModel(model.id)}
                        style={{ width: 14, height: 14, accentColor: "var(--accent)" }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model.id}</div>
                        <div style={{ fontSize: 10, color: testLabel ? testColor : "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={testTitle}>
                          {remote?.ownedBy ?? "unknown"}{testLabel ? ` · ${testLabel}` : ""}
                        </div>
                      </div>
                      <span style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{model.contextWindow}</span>
                      <span style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{model.maxTokens}</span>
                      <span style={{ fontSize: 10, color: model.reasoning ? "var(--accent)" : "var(--text-dim)" }}>{model.reasoning ? "reasoning" : ""}</span>
                      <span style={{ fontSize: 10, color: model.input?.includes("image") ? "var(--accent)" : "var(--text-dim)" }}>{model.input?.includes("image") ? "image" : ""}</span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "10px 16px", borderTop: "1px solid var(--border)", flexShrink: 0 }}>
          <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
            {selectedNewCount} new / {selectedCount} selected
            {success && targetProviderName
              ? ` · ${existingTarget ? "将写入已有 provider" : "将新建 provider"}「${flattenConfirmLabel(targetProviderName)}」`
              : ""}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button onClick={onClose} style={{ padding: "6px 14px", background: "none", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", cursor: "pointer", fontSize: 13 }}>
              Cancel
            </button>
            <button
              onClick={importSelected}
              disabled={!canImport}
              style={{
                padding: "6px 16px",
                background: canImport ? "var(--accent)" : "var(--bg-panel)",
                border: "none",
                borderRadius: 6,
                color: canImport ? "#fff" : "var(--text-dim)",
                cursor: canImport ? "pointer" : "not-allowed",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Import selected
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function ModelsConfig({
  onClose,
  embedded = false,
  onSaved,
}: {
  onClose: () => void;
  embedded?: boolean;
  /** 保存成功后的回调（embedded 下用来刷新模型列表；独立弹窗下会紧接着 onClose）。 */
  onSaved?: () => void;
}) {
  const [config, setConfig] = useState<ModelsJson>({ providers: {} });
  // 磁盘上哪些 provider 已有 apiKey / **provider 级** headers（GET 只给布尔，不回显内容）。
  const [apiKeyConfigured, setApiKeyConfigured] = useState<Record<string, boolean>>({});
  const [headersConfiguredProvider, setHeadersConfiguredProvider] = useState<Record<string, boolean>>({});
  /**
   * 本次编辑里被删掉的 header 行（墓碑）：`{ provider, modelId?, names[] }`。
   *
   * 服务端「省略即沿用磁盘原值」，所以删行必须显式声明，否则保存后 header 又回来了。
   * 只有基线里本来就有的名字才记（见 `HeaderRowsEditor.removeRow`）；保存成功后清空，
   * 失败则保留，用户重试时仍是同一份意图。
   */
  const [headerRemovals, setHeaderRemovals] = useState<HeaderRemoval[]>([]);
  // models.json 解析失败时服务端回 200 + 空配置 + 这条文案；PUT 会被 500 拒绝。
  const [configError, setConfigError] = useState<string | null>(null);
  /**
   * 文件里有 `//` 注释 / 尾逗号时的提醒（pi 允许，但保存会写回标准 JSON）。
   * 只在载入时置位；保存成功后清掉 —— 刚写进去的那份文件是标准 JSON。
   */
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  /**
   * 重命名后「新名 → 磁盘上的旧名」。
   *
   * 凭据写-only 之后，浏览器手里没有 key，保存时只能靠名字取回磁盘原值；而重命名恰恰让
   * 名字对不上（`mergeModelsConfigSecrets` 按新名去旧配置里找不到 → key 静默丢失）。
   * 这份映射随 PUT 一起提交，服务端按旧名找回原值。保存成功后清空，不重复提交。
   * 同时重命名多个 provider 时会各占一条（UI 一次只重命名一个，所以正常只有一条）。
   */
  const [apiKeyFrom, setApiKeyFrom] = useState<Record<string, string> | null>(null);
  /**
   * 改了 model id 的行：`provider → (新 id → 磁盘旧 id)`。
   *
   * model 级 `headers` 在磁盘上按 id 存，值从不回传浏览器 —— 改 id 时不给别名，
   * 服务端按新 id 查不到就把整个 `headers` 键丢掉，且**不可恢复**。
   * 写入时机是 `updateModel()`（用户在详情里改 id 的那一刻），不是保存时：
   * 那时还知道基线里的旧 id，之后 `models[]` 里只剩新值。
   * 与 `apiKeyFrom` 同生命周期（保存成功清空、失败保留、重新载入清空）。
   */
  const [modelIdFrom, setModelIdFrom] = useState<ModelIdAliases>(new Map());
  /**
   * 用户点了 Clear 的 provider：`apiKey` 的语义是「空 / 缺省 = 沿用磁盘值」，
   * 所以删除必须走显式墓碑（`apiKeyRemoved`），保存后磁盘上**没有这个键**。
   * 与 `apiKeyFrom` / `modelIdFrom` 同生命周期。
   */
  const [apiKeyRemoved, setApiKeyRemoved] = useState<Record<string, true>>({});
  /**
   * 上次读到的 `models.json` 版本号（`X-Models-Config-Revision`）。保存时随 `PUT` 提交，
   * 服务端比对不上就 409 —— 防止「另一个标签页 / 手改文件」的改动被整份覆盖。
   * `null` = 还不知道（回读失败等），此时保存不带这个头 = 无条件写，绝不制造假冲突。
   */
  const [revision, setRevision] = useState<string | null>(null);
  /** 内存里的「磁盘视图」：只在载入/保存成功时更新，供 `updateModel` 比较旧 id。 */
  const baselineConfigRef = useRef<ModelsJson>({ providers: {} });
  // 本次编辑里新加（或删后重建）的 provider 名：用于「该名字下已有保存的凭据」提示。
  const [freshProviderNames, setFreshProviderNames] = useState<Record<string, true>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 409 三方合并后的冲突报告（保留 N / 替换 M / 无法保留的改名回取 K）。null = 无冲突。
  const [conflictBanner, setConflictBanner] = useState<{ kept: number; replaced: number; replacedLabels: string[]; dropped: string[] } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>([]);
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  // 添加模型向导：presetId 为 null 时从「完全自定义」起步；百炼卡传 "bailian"。
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardPresetId, setWizardPresetId] = useState<string | undefined>(undefined);
  // 最近一次成功与磁盘对齐的配置（用于 dirty 判断与 embedded Cancel 回滚）。
  // 用 stableJson 而不是 JSON.stringify：服务端 sanitize 重建对象后键序会变。
  const savedSnapshotRef = useRef<string>(stableJson({ providers: {} }));

  const loadOAuthProviders = useCallback(() => {
    fetch("/api/auth/providers")
      .then((r) => r.json())
      .then((d: { providers: OAuthProvider[] }) => setOauthProviders(d.providers))
      .catch(() => {});
  }, []);

  const loadApiKeyProviders = useCallback(() => {
    fetch("/api/auth/all-providers")
      .then((r) => r.json())
      .then((d: { providers: ApiKeyProvider[] }) => setApiKeyProviders(d.providers))
      .catch(() => {});
  }, []);

  /** 把一次 `GET /api/models-config` 的结果整体应用为「当前 + 基线 + 新的 revision」。 */
  const applyLoadedConfig = useCallback((loaded: {
    config: ModelsJson;
    apiKeyConfigured: Record<string, boolean>;
    headersConfiguredProvider: Record<string, boolean>;
    configError: string | null;
    configNotice?: string | null;
    revision: string | null;
  }) => {
    savedSnapshotRef.current = stableJson(loaded.config);
    baselineConfigRef.current = loaded.config;
    setRevision(loaded.revision);
    setConfig(loaded.config);
    setApiKeyConfigured(loaded.apiKeyConfigured);
    setHeadersConfiguredProvider(loaded.headersConfiguredProvider);
    setConfigError(loaded.configError);
    setConfigNotice(loaded.configNotice ?? null);
    // 重新载入 = 新的磁盘基线：之前的别名与墓碑都不再成立。
    setApiKeyFrom(null);
    setModelIdFrom(new Map());
    setApiKeyRemoved({});
    setHeaderRemovals([]);
    setFreshProviderNames({});
    setConflictBanner(null);
  }, []);

  useEffect(() => {
    fetchModelsConfig()
      .then((loaded) => {
        applyLoadedConfig(loaded);
        const keys = Object.keys(loaded.config.providers ?? {});
        if (keys.length > 0) setSelection({ type: "provider", name: keys[0] });
      })
      .catch(() => {
        savedSnapshotRef.current = stableJson({ providers: {} });
        baselineConfigRef.current = { providers: {} };
        setConfig({ providers: {} });
        setApiKeyConfigured({});
        setHeadersConfiguredProvider({});
        setHeaderRemovals([]);
        setConfigError("无法读取 models.json，请检查服务端日志");
        setConfigNotice(null);
      })
      .finally(() => setLoading(false));
    loadOAuthProviders();
    loadApiKeyProviders();
  }, [loadOAuthProviders, loadApiKeyProviders, applyLoadedConfig]);

  const updateProvider = useCallback((name: string, p: ProviderEntry) => {
    setConfig((prev) => ({ ...prev, providers: { ...(prev.providers ?? {}), [name]: p } }));
  }, []);

  /** 磁盘上有 key 且没有待删墓碑 —— 占位符 / 绿点都用这个派生值，不改写 `apiKeyConfigured` 本身。 */
  const keyConfiguredFor = useCallback(
    (name: string) => apiKeyConfigured[name] === true && apiKeyRemoved[name] !== true,
    [apiKeyConfigured, apiKeyRemoved],
  );

  const clearApiKey = useCallback((name: string) => {
    if (!window.confirm(
      `删除 provider「${flattenConfirmLabel(name)}」已保存的 apiKey？\n`
      + "保存后 models.json 里不再有这个字段；auth.json 的登录凭据不受影响。",
    )) return;
    setApiKeyRemoved((prev) => ({ ...prev, [name]: true }));
  }, []);

  const renameProvider = useCallback((oldName: string, newName: string): string | null => {
    if (newName === oldName) return null;
    // provider 名就是 `models.json` 的键，也会进 `/api/models` 里的 `provider:model` 标识，
    // 还会出现在 `ANNOVIBE_*` 把持的环境变量名里 —— 只允许一个保守的字符集。
    if (!/^[A-Za-z0-9._-]+$/.test(newName)) return "只能包含字母、数字、. _ -";
    // 重名不能静默覆盖：目标名已被另一个 provider 占据时直接拒绝
    if (config.providers?.[newName]) return "已存在同名 provider";
    setConfig((prev) => {
      const entries = Object.entries(prev.providers ?? {});
      const idx = entries.findIndex(([k]) => k === oldName);
      if (idx === -1) return prev;
      entries[idx] = [newName, entries[idx][1]];
      return { ...prev, providers: Object.fromEntries(entries) };
    });
    // 本地「已存凭据」跟着改键名，否则重命名后占位符立刻变回「没 key」，提示也丢了。
    setApiKeyConfigured((prev) => {
      if (!(oldName in prev)) return prev;
      const next = { ...prev, [newName]: prev[oldName] };
      delete next[oldName];
      return next;
    });
    setHeadersConfiguredProvider((prev) => {
      if (!(oldName in prev)) return prev;
      const next = { ...prev, [newName]: prev[oldName] };
      delete next[oldName];
      return next;
    });
    // 待删墓碑同样按 provider 名索引。
    setApiKeyRemoved((prev) => {
      if (!(oldName in prev)) return prev;
      const next = { ...prev };
      delete next[oldName];
      next[newName] = true;
      return next;
    });
    // model id 别名簿也要跟着换 provider 键，否则改名后保存时别名查不到、model 级 header 会丢。
    setModelIdFrom((prev) => {
      if (!prev.has(oldName)) return prev;
      const next = new Map(prev);
      const perProvider = next.get(oldName) as ModelIdAliases extends Map<string, infer V> ? V : never;
      next.delete(oldName);
      next.set(newName, perProvider);
      return next;
    });
    // 墓碑里的 provider 名也得跟着改：否则改名后保存时这条墓碑会被当成“已删除的 provider”丢掉。
    setHeaderRemovals((prev) => (
      prev.some((removal) => removal.provider === oldName)
        ? prev.map((removal) => (removal.provider === oldName ? { ...removal, provider: newName } : removal))
        : prev
    ));
    // 记下「新名 → 磁盘旧名」，随保存一起提交：key 按旧名从磁盘取回，不会丢（链式重命名跟到原始名）。
    setApiKeyFrom((prev) => {
      const source = prev?.[oldName] ?? (apiKeyConfigured[oldName] === true ? oldName : null);
      if (!source) return prev;
      const next = { ...(prev ?? {}) };
      delete next[oldName];
      // 改回原名时名字已经对得上，不需要别名。
      if (source !== newName) next[newName] = source;
      return Object.keys(next).length > 0 ? next : null;
    });
    setSelection((prev) => {
      if (!prev) return prev;
      if (prev.type === "provider" && prev.name === oldName) return { type: "provider", name: newName };
      if (prev.type === "model" && prev.providerName === oldName) return { ...prev, providerName: newName };
      return prev;
    });
    return null;
  }, [apiKeyConfigured, config.providers]);

  const deleteProvider = useCallback((name: string) => {
    // 只删 models.json 里的 provider 条目：`~/.pi/agent/auth.json` 里的凭据不会被删，
    // 仍对这个 provider 生效。文案必须说清，否则用户会误以为删配置等于吊销了 key。
    if (!window.confirm(
      `删除 provider「${flattenConfirmLabel(name)}」？\n`
      + "其下的模型配置会从 models.json 移除；已保存的登录凭据不受影响（可在凭据页单独移除）。",
    )) return;
    // 选中项要跟着走，否则删完当前 provider 后右栏还指向一个不存在的条目。
    // 这里从闭包的 `config.providers` 算出结果，而不是在 `setConfig` 的 updater 里 `setSelection`：
    // updater 必须是纯的（StrictMode 会双跑），在里面改别的 state 只是靠幂等侬幸成立。
    const remaining = Object.keys(config.providers ?? {}).filter((other) => other !== name);
    setConfig((prev) => {
      const providers = { ...(prev.providers ?? {}) };
      delete providers[name];
      return { ...prev, providers };
    });
    setSelection(remaining.length > 0 ? { type: "provider", name: remaining[0] } : null);
  }, [config.providers]);

  const addModel = useCallback((providerName: string) => {
    // 新行的 index 同样从闭包算（= 现有行数），updater 保持只改 config。
    const index = config.providers?.[providerName]?.models?.length ?? 0;
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? []), { id: "" }];
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
    setSelection({ type: "model", providerName, index });
  }, [config.providers]);

  const updateModel = useCallback((providerName: string, index: number, m: ModelEntry) => {
    // 旧 id 从基线取（按同一行的下标）：基线是上一次成功保存/载入时的磁盘内容。
    const baselineId = baselineConfigRef.current.providers?.[providerName]?.models?.[index]?.id ?? "";
    const nextId = typeof m.id === "string" ? m.id.trim() : "";
    if (baselineId && nextId && baselineId !== nextId) {
      const perProvider = new Map(modelIdFrom.get(providerName) ?? []);
      // 压平成单跳：a→b→c 记成 c→a（服务端只跟随一跳，链会成环）。
      const original = perProvider.get(baselineId) ?? baselineId;
      if (original === nextId) perProvider.delete(nextId);
      else perProvider.set(nextId, original);
      setModelIdFrom((prev) => {
        const next = new Map(prev);
        if (perProvider.size > 0) next.set(providerName, perProvider);
        else next.delete(providerName);
        return next;
      });
      // 同一个 model 的 header 墓碑跟着改 id，否则保存后墓碑指向一个不存在的 id 被丢掉，
      // 用户删掉的 header 会在新 id 上「复活」。
      setHeaderRemovals((prev) => (
        prev.some((removal) => removal.provider === providerName && removal.modelId === baselineId)
          ? prev.map((removal) => (removal.provider === providerName && removal.modelId === baselineId
            ? { ...removal, modelId: nextId }
            : removal))
          : prev
      ));
    }
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      models[index] = m;
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, [modelIdFrom]);

  const removeModel = useCallback((providerName: string, index: number) => {
    const provider = config.providers?.[providerName] ?? {};
    const removedId = provider.models?.[index]?.id ?? "";
    const label = flattenConfirmLabel(removedId || "new model");
    // 同名覆盖条目会继续覆盖**内置目录**里同 id 的模型，不会随着 `models[]` 里那一行一起消失。
    const hasOverride = Boolean(removedId) && Boolean(provider.modelOverrides?.[removedId]);
    if (!window.confirm(
      `删除模型「${label}」？\n保存后生效。`
      + (hasOverride ? `\n其同名覆盖条目（modelOverrides."${flattenConfirmLabel(removedId)}"）会一并删除。` : ""),
    )) return;
    setConfig((prev) => {
      const current = prev.providers?.[providerName] ?? {};
      const models = [...(current.models ?? [])];
      models.splice(index, 1);
      const overrides = current.modelOverrides;
      const nextOverrides = removedId && overrides?.[removedId]
        ? (() => {
          const rest = { ...overrides };
          delete rest[removedId];
          return Object.keys(rest).length > 0 ? rest : undefined;
        })()
        : overrides;
      return {
        ...prev,
        providers: {
          ...(prev.providers ?? {}),
          // 删空时保留 `[]`（不再写 `undefined`）：`sanitizeModelsConfig` 的权威形状是数组，
          // 两种写法虽然 schema 都收，但回读基线会因为形状不同多算一次 dirty。
          [providerName]: { ...current, models, ...(nextOverrides === overrides ? {} : { modelOverrides: nextOverrides }) },
        },
      };
    });
    setSelection({ type: "provider", name: providerName });
  }, [config.providers]);

  const importDiscoveredProvider = useCallback((providerName: string, provider: ProviderEntry, selectedCount: number) => {
    setConfig((prev) => ({
      ...prev,
      providers: {
        ...(prev.providers ?? {}),
        [providerName]: provider,
      },
    }));
    setSelection({ type: "provider", name: providerName });
    // 向导 / 探测导入都走这里：标记为本次新增，让「该名字下已有保存的凭据」提示能生效。
    setFreshProviderNames((prev) => ({ ...prev, [providerName]: true }));
    setSavedOk(false);
    setSaveError(null);
    setSaveNotice(`${selectedCount} model${selectedCount === 1 ? "" : "s"} imported. Click Save to write models.json.`);
  }, []);

  /**
   * 保存成功后的基线回读。
   *
   * 服务端会再跑一遍 `sanitizeModelsConfig`（过滤空 id、归一化 cost 组），落盘内容可能与
   * 送出去的 payload 不同；拿 payload 当基线会让「保存 → Cancel」把未归一化的内容回灌进
   * 编辑器，与磁盘分叉。回读失败（网络 / 非 2xx / 非 JSON）时退回调用方给的 fallback ——
   * 至少不会把刚保存成功的内容立刻判成 dirty。
   *
   * 回读结果同时带回 `apiKeyConfigured` / `headersConfiguredProvider`：GET 已脱敏，这是保存后
   * 唯一能确认「凭据真的在」的信息。
   */
  type ReadBack = {
    snapshot: string;
    config: ModelsJson;
    revision: string | null;
    configured: Record<string, boolean>;
    configuredHeaders: Record<string, boolean>;
  };

  const readBackSavedConfig = useCallback(async (fallback: ReadBack): Promise<ReadBack> => {
    try {
      const loaded = await fetchModelsConfig();
      return {
        snapshot: stableJson(loaded.config),
        config: loaded.config,
        revision: loaded.revision,
        configured: loaded.apiKeyConfigured,
        configuredHeaders: loaded.headersConfiguredProvider,
      };
    } catch {
      // 回读失败时退回「本地清空凭据后的 payload」：形状可能与磁盘略有差异（服务端 sanitize
      // 会补 cost 四键、滤掉空 id 行），下一次保存前的 dirty 判断会多弹一次确认，但不会丢数据。
      return fallback;
    }
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    setSavedOk(false);
    // stableJson 同时用作请求体与回读失败时的基线：键序无关才能和服务端归一化后的结果对齐。
    // 重命名过的 provider 额外带一条别名映射，让服务端按**旧名**取回磁盘上的凭据：
    // 凭据写-only 后浏览器手里没有 key，不给别名就等于重命名即丢 key。
    // 只提交仍然存在的目标名（重命名后又删掉的 provider 不该参与）。
    const pendingAliases = Object.fromEntries(
      Object.entries(apiKeyFrom ?? {}).filter(([newName]) => Boolean(config.providers?.[newName])),
    );
    // 删除墓碑：只提交仍然有意义的部分（provider/model 还在、名字还是“不在 headers 里”）。
    const pendingRemovals = headerRemovalPayload(config, headerRemovals);
    // model id 别名：只提交「provider 还在、新 id 还在 models[] 里」的部分。
    const pendingModelAliases = modelIdAliasPayload(modelIdFrom, config.providers);
    const extra: Record<string, unknown> = {};
    if (Object.keys(pendingAliases).length > 0) extra.apiKeyFrom = pendingAliases;
    if (pendingRemovals.length > 0) extra.headersRemoved = pendingRemovals;
    if (Object.keys(pendingModelAliases).length > 0) extra.modelIdFrom = pendingModelAliases;
    // 待删 key：只提交「provider 还在、用户没有又填一个新 key」的部分（那种情况是替换不是删除）。
    const pendingKeyRemovals = apiKeyRemovalPayload(
      Object.keys(apiKeyRemoved).filter((name) => apiKeyRemoved[name] === true),
      config.providers,
    );
    if (pendingKeyRemovals.length > 0) extra.apiKeyRemoved = pendingKeyRemovals;
    const payload = stableJson(config);
    try {
      const res = await fetch("/api/models-config", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          // 并发栅栏：只有知道上次读到的版本时才带这个头（不知道就无条件写，绝不制造假冲突）。
          ...(revision ? { "X-Models-Config-Revision": revision } : {}),
        },
        body: Object.keys(extra).length > 0 ? stableJson({ ...config, ...extra }) : payload,
      });
      const d = await res.json() as { success?: boolean; error?: string; code?: string };
      if (res.status === 409) {
        // 磁盘在本次编辑期间被别处改过：三方合并保留仍有效的草稿改动，冲突处让位磁盘并报告。
        // 不再整份重载静默丢草稿（借鉴方案 v2 P3）。服务端 fence 不动。
        try {
          const latest = await fetchModelsConfig();
          const result = mergeConfigAfterConflict({
            base: baselineConfigRef.current,
            draft: config,
            latest: latest.config,
            intents: { apiKeyFrom, modelIdFrom, headerRemovals, apiKeyRemoved },
            latestApiKeyConfigured: latest.apiKeyConfigured,
          });
          savedSnapshotRef.current = stableJson(latest.config);
          baselineConfigRef.current = latest.config;
          setRevision(latest.revision);
          setConfig(result.merged as ModelsJson);
          setApiKeyConfigured(latest.apiKeyConfigured);
          setHeadersConfiguredProvider(latest.headersConfiguredProvider);
          setConfigError(latest.configError);
          setConfigNotice(latest.configNotice);
          setApiKeyFrom(result.intents.apiKeyFrom);
          setModelIdFrom(result.intents.modelIdFrom);
          setHeaderRemovals(result.intents.headerRemovals as HeaderRemoval[]);
          setApiKeyRemoved(result.intents.apiKeyRemoved);
          setFreshProviderNames(result.freshProviderNames);
          // 合并可能删了某条 model：选中下标越界时退回 provider 详情。
          setSelection((prev) => {
            if (!prev || prev.type !== "model") return prev;
            const models = result.merged.providers?.[prev.providerName]?.models;
            if (Array.isArray(models) && prev.index < models.length) return prev;
            return result.merged.providers?.[prev.providerName]
              ? { type: "provider", name: prev.providerName }
              : null;
          });
          if (shouldShowConflictBanner(result, latest.config)) {
            setConflictBanner({
              kept: result.kept.length,
              replaced: result.replaced.length,
              replacedLabels: result.replaced.map((c) => c.label),
              dropped: result.dropped.map((c) => c.label),
            });
            setSaveError(null);
          } else {
            setConflictBanner(null);
            setSaveError(d.error ?? "配置已在别处被修改，已载入最新配置");
          }
        } catch {
          // fetch/merge 失败：**保留草稿**（绝不静默丢弃），只报错。用户可重试保存，
          // 或显式点「重新载入」放弃本次改动（丢弃必须是用户动作）。
          setSaveError("配置已在别处被修改，自动合并失败；草稿已保留，可重试保存或重新载入");
        }
      } else if (!res.ok || d.error) setSaveError(d.error ?? `HTTP ${res.status}`);
      else {
        // key 已落盘且不会再回传：把编辑器里的明文清掉，否则基线（脱敏后的 ""）
        // 与状态永远不一致，保存完立刻判成 dirty。
        // headers 同理（两级），并用保存前的磁盘基线判断哪些 header 名本来就存在；
        // 墓碑里的名字保存后已不在磁盘上，不能再从基线补回编辑器（否则删掉的行会“复活”）。
        let baseline: ModelsJson = { providers: {} };
        try {
          baseline = JSON.parse(savedSnapshotRef.current) as ModelsJson;
        } catch {
          baseline = { providers: {} };
        }
        const blanked = blankSecretsForBaseline(
          config,
          baseline,
          pendingAliases,
          pendingRemovals,
          pendingModelAliases,
        );
        // 保存后能确认的「已配置」= 原来就有 key + 本次刚输入的 key；
        // 从当前 provider 集合重建，删掉的 provider 不会留下陈旧的绿点。
        const configuredAfterSave: Record<string, boolean> = {};
        for (const [name, p] of Object.entries(config.providers ?? {})) {
          // 待删的 provider：保存后磁盘上没有 key，绿点必须灭（否则用户以为删失败了）。
          configuredAfterSave[name] = keyConfiguredFor(name) || isSecretConfigured(p?.apiKey);
        }
        // headers 只算 provider 级（与服务端 `headersConfiguredProvider` 同口径）：原来就有，
        // 或者本次刚输入了 provider 级非空值。model 级的值单独由编辑器自己判断。
        const headersAfterSave: Record<string, boolean> = {};
        for (const [name, p] of Object.entries(config.providers ?? {})) {
          headersAfterSave[name] = headersConfiguredProvider[name] === true
            || Object.values(p?.headers ?? {}).some(isSecretConfigured);
        }
        const readBack = await readBackSavedConfig({
          snapshot: stableJson(blanked),
          config: blanked,
          revision: null,
          configured: configuredAfterSave,
          configuredHeaders: headersAfterSave,
        });
        savedSnapshotRef.current = readBack.snapshot;
        baselineConfigRef.current = readBack.config;
        setRevision(res.headers.get("X-Models-Config-Revision") ?? readBack.revision);
        setConfigError(null);
        // 刚写回去的是 `JSON.stringify()` 的结果：注释与尾逗号已经不在文件里了。
        setConfigNotice(null);
        setApiKeyConfigured(readBack.configured);
        setHeadersConfiguredProvider(readBack.configuredHeaders);
        // 状态跟随**回读**（磁盘真实形状），不是本地 payload：服务端 sanitize 会补齐 cost 四键、
        // 收敛 input 模态、滤掉空 id 行，用 payload 当基线就永远差一点点 → 保存完立刻 dirty。
        setConfig(readBack.config);
        // 回读可能因为 sanitize 而少了某一行：当前选中的 model 下标越界时退回 provider 详情。
        setSelection((prev) => {
          if (!prev || prev.type !== "model") return prev;
          const models = readBack.config.providers?.[prev.providerName]?.models;
          if (Array.isArray(models) && prev.index < models.length) return prev;
          return readBack.config.providers?.[prev.providerName]
            ? { type: "provider", name: prev.providerName }
            : null;
        });
        // 别名已生效（key 已跟着改名落盘），清掉以免下次保存重复提交；
        // 墓碑同理：目标 header 已从磁盘删除，重复提交会在下次保存时无意义地再删一遍。
        setApiKeyFrom(null);
        setModelIdFrom(new Map());
        setHeaderRemovals([]);
        setFreshProviderNames({});
        setConflictBanner(null);
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
        // embedded 下没有 onClose 这条通道（它会关掉整个 SettingsDialog），改由父组件注入
        // onSaved 来刷新模型列表；未注入时退回旧行为（关设置后才刷新）。
        onSaved?.();
        if (embedded) {
          if (!onSaved) {
            setSaveNotice("已写入 models.json。模型列表会在关闭设置后重新加载。");
          }
        } else {
          // 独立弹窗保存即完成：主动关掉，onClose 才是活路径；
          // embedded 模式下 onClose 仍只由 Cancel / × 触发（且带 dirty 确认）。
          onClose();
        }
      }
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setSaving(false);
    }
  }, [config, keyConfiguredFor, apiKeyFrom, modelIdFrom, apiKeyRemoved, revision, headersConfiguredProvider, headerRemovals, embedded, onClose, onSaved, readBackSavedConfig]);

  /**
   * 「重新载入」：`configError`（文件读不出来）是唯一一种只能靠外部动作解决的保存阻塞。
   * 用户在编辑器里修好 `models.json` 之后，这里重新取一份 —— 失败时保留旧状态并提示，
   * 绝不把「读不出来」悄悄换成一份空配置（那正是 `parseError` 分支要防的事）。
   */
  const handleReload = useCallback(async () => {
    try {
      applyLoadedConfig(await fetchModelsConfig());
      setSaveError(null);
      setSaveNotice(null);
    } catch {
      setSaveError("重新载入失败，请检查服务端日志");
    }
  }, [applyLoadedConfig]);

  /** 有未保存改动时取消要先确认；embedded 模式只回滚编辑器，不把整个 SettingsDialog 关掉。 */
  const handleCancel = useCallback(() => {
    const dirty = stableJson(config) !== savedSnapshotRef.current
      || Object.keys(apiKeyRemoved).length > 0;
    if (dirty && !window.confirm("放弃未保存的修改？")) return;
    if (embedded) {
      try {
        setConfig(JSON.parse(savedSnapshotRef.current) as ModelsJson);
      } catch {
        setConfig({ providers: {} });
      }
      setSaveError(null);
      setSaveNotice(null);
      return;
    }
    onClose();
  }, [config, apiKeyRemoved, embedded, onClose]);

  /**
   * 记一条删除墓碑（`kind` 决定删的是 provider / `models[]` / `modelOverrides` 里的 headers）。
   *
   * 只有「基线里本来就有这个名字」才记 —— 判断由 `HeaderRowsEditor` 用挂载时的键集合做，
   * 新加后又删掉的空行不会产生墓碑。
   */
  const recordHeaderRemoval = useCallback((
    provider: string,
    modelId: string | undefined,
    name: string,
    kind: HeaderScope,
  ) => {
    setHeaderRemovals((prev) => addHeaderRemoval(prev, provider, modelId, name, kind));
  }, []);

  const providers = Object.entries(config.providers ?? {});
  // 保存前的字段闸门（与 `PUT /api/models-config` 同一份规则）。有问题就禁用 Save 并在 footer
  // 显示首条 `path + message`：校验在服务端会 400，但那时用户已经点过一次保存、也看不出是哪一行。
  // 已知副作用：磁盘上本来就非法的手写配置会暂时存不了，直到改对为止（这正是目的）。
  const fieldIssues = useMemo(() => {
    const check = validateModelsConfigFields(config.providers);
    return check.ok ? [] : check.issues;
  }, [config]);
  /**
   * Save 禁用的原因，`null` = 可以保存。
   *
   * `configError` 排第一：`models.json` 读不出来时服务端 `PUT` 会直接拒绝写盘（别覆盖一份
   * 还能手工抢救的文件），让用户点进去只会撞一个必然失败的请求。顶部横幅有整句提示，
   * footer 这里是同一份原因的精简版。
   */
  const saveBlockedReason = configError
    ?? (fieldIssues.length > 0
      ? `${fieldIssues[0].path}：${fieldIssues[0].message}`
        + (fieldIssues.length > 1 ? `（共 ${fieldIssues.length} 处）` : "")
      : null);
  const saveBlocked = saveBlockedReason !== null;
  const activeOAuth = oauthProviders.filter((p) => p.loggedIn);
  const activeApiKey = apiKeyProviders.filter((p) => p.configured);
  // 树的凭据点：三个数据源（models.json 的 apiKey、`/api/auth/all-providers`、
  // `/api/auth/providers`）都在本组件手里，树只拿「名字 → 状态」的映射。
  // A `Map` rather than `{}`: provider names come from models.json, and assigning
  // `obj["__proto__"] = "configured"` would hit the prototype setter instead of
  // creating an own key (unreachable today, but the tree should not depend on that).
  const providerCredentialDots = new Map<string, CredentialDot>();
  for (const [pName] of providers) {
    providerCredentialDots.set(pName, credentialDot(pName, apiKeyProviders, oauthProviders, keyConfiguredFor(pName)));
  }

  // Resolve current detail
  const detailContent = (() => {
    if (!selection) return null;
    if (selection.type === "oauth") {
      const p = oauthProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <OAuthDetail key={p.id} provider={p} onRefresh={loadOAuthProviders} />;
    }
    if (selection.type === "apikey") {
      const p = apiKeyProviders.find((p) => p.id === selection.providerId);
      if (!p) return null;
      return <ApiKeyDetail key={p.id} provider={p} onRefresh={loadApiKeyProviders} />;
    }
    if (selection.type === "provider") {
      const provider = config.providers?.[selection.name];
      if (!provider) return null;
      return (
        <ProviderDetail
          key={selection.name}
          name={selection.name}
          provider={provider}
          apiKeyConfigured={keyConfiguredFor(selection.name)}
          apiKeyRemovalPending={apiKeyRemoved[selection.name] === true}
          onClearApiKey={() => clearApiKey(selection.name)}
          providerHeadersConfigured={headersConfiguredProvider[selection.name] === true}
          onHeaderRemoved={(headerName) => recordHeaderRemoval(selection.name, undefined, headerName, "provider")}
          // 覆盖级 headers 的墓碑带 override id + 显式 kind：同一个 model id 在 models[]
          // 与 modelOverrides 里各有一份 headers，不区分就会串台。
          onOverrideHeaderRemoved={(overrideId, headerName) => recordHeaderRemoval(selection.name, overrideId, headerName, "modelOverride")}
          isFreshlyAdded={freshProviderNames[selection.name] === true}
          onChange={(p) => updateProvider(selection.name, p)}
          onRename={(n) => renameProvider(selection.name, n)}
          onDelete={() => deleteProvider(selection.name)}
        />
      );
    }
    const provider = config.providers?.[selection.providerName];
    const model = provider?.models?.[selection.index];
    if (!model) return null;
    return (
      <ModelDetail
        key={`${selection.providerName}-${selection.index}`}
        providerName={selection.providerName}
        provider={provider}
        model={model}
        onChange={(m) => updateModel(selection.providerName, selection.index, m)}
        onDelete={() => removeModel(selection.providerName, selection.index)}
        // 墓碑必须带 model id（服务端按 id 定位 models[] 条目）；id 还空着的模型保存时会被
        // sanitize 滤掉，没有可删的磁盘条目，不必记。
        onHeaderRemoved={model.id
          ? (headerName) => recordHeaderRemoval(selection.providerName, model.id, headerName, "model")
          : undefined}
      />
    );
  })();

  return (
    <>
    <div
      className="models-config-root"
      style={embedded
        ? { height: "100%", minHeight: 0, display: "flex", alignItems: "stretch", justifyContent: "stretch" }
        : { position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (!embedded && e.target === e.currentTarget) handleCancel(); }}>
      <div className="models-config-shell" style={{
        width: embedded ? "100%" : 860,
        height: embedded ? "100%" : "78vh",
        background: "var(--bg)",
        border: embedded ? "none" : "1px solid var(--border)",
        borderRadius: embedded ? 0 : 10,
        display: "flex",
        flexDirection: "column",
        boxShadow: embedded ? "none" : "0 8px 32px rgba(0,0,0,0.18)",
        overflow: "hidden",
      }}>

        {/* Header */}
        {!embedded && <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text)" }}>Models</span>
            <code style={{ fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>~/.pi/agent/models.json</code>
          </div>
          <button onClick={handleCancel} style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "2px 6px" }}>×</button>
        </div>}

        {/* models.json 读不出来：编辑照常，但保存会被服务端拒绝，必须提前说 */}
        {configError && (
          <div
            role="alert"
            style={{
              flexShrink: 0, padding: "6px 12px", fontSize: 12, lineHeight: "18px",
              background: "rgba(239,68,68,0.08)", borderBottom: "1px solid rgba(239,68,68,0.25)",
              color: "#ef4444", display: "flex", alignItems: "center", gap: 10,
            }}
          >
            <span style={{ flex: 1 }}>{configError}</span>
            {/* 用户在外面把文件修好（补语法 / 删掉失效链接）后不必关掉整个设置面板 */}
            <button
              onClick={handleReload}
              style={{
                flexShrink: 0, padding: "2px 10px", background: "none",
                border: "1px solid rgba(239,68,68,0.4)", borderRadius: 5,
                color: "#ef4444", cursor: "pointer", fontSize: 12,
              }}
            >
              重新载入
            </button>
          </div>
        )}

        {/* 注释 / 尾逗号：pi 能读，但本编辑器按标准 JSON 写回 —— 提醒，不阻止保存 */}
        {configNotice && (
          <div
            role="status"
            style={{
              flexShrink: 0, padding: "6px 12px", fontSize: 12, lineHeight: "18px",
              background: "var(--bg-panel)", borderBottom: "1px solid var(--border)",
              color: "var(--text-muted)",
            }}
          >
            {configNotice}
          </div>
        )}

        {/* 409 三方合并报告：保留的改动 / 让位磁盘的 / 无法保留的改名回取（复审修正 C：dropped 永不被吞） */}
        {conflictBanner && (
          <div
            role="status"
            style={{
              flexShrink: 0, padding: "6px 12px", fontSize: 12, lineHeight: "18px",
              background: "rgba(234,179,8,0.08)", borderBottom: "1px solid rgba(234,179,8,0.3)",
              color: "rgba(234,179,8,0.95)", display: "flex", alignItems: "baseline", gap: 10,
            }}
          >
            <span style={{ flex: 1 }}>
              磁盘配置已更新：保留 {conflictBanner.kept} 处改动，{conflictBanner.replaced} 处被新配置替换
              {conflictBanner.replacedLabels.length > 0 && (
                <span style={{ color: "var(--text-dim)" }}>（{conflictBanner.replacedLabels.join("、")}）</span>
              )}
              {conflictBanner.dropped.length > 0 && (
                <span style={{ display: "block", color: "#ef4444" }}>
                  改名 / 删除有 {conflictBanner.dropped.length} 项无法保留：{conflictBanner.dropped.join("、")}
                </span>
              )}
            </span>
            <button
              onClick={() => setConflictBanner(null)}
              style={{ flexShrink: 0, background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 14, padding: "0 4px" }}
            >
              ×
            </button>
          </div>
        )}

        {/* Body */}
        <div className="models-config-body" style={{ flex: 1, display: "flex", overflow: "hidden" }}>

          {/* Left: tree（纯展示组件，状态与凭据点计算都在本组件里） */}
          <ModelsConfigTree
            activeOAuth={activeOAuth}
            activeApiKey={activeApiKey}
            providers={providers}
            selection={selection}
            loading={loading}
            credentialDots={providerCredentialDots}
            onSelectOAuth={(providerId) => setSelection({ type: "oauth", providerId })}
            onSelectApiKey={(providerId) => setSelection({ type: "apikey", providerId })}
            onSelectProvider={(name) => setSelection({ type: "provider", name })}
            onSelectModel={(providerName, index) => setSelection({ type: "model", providerName, index })}
            onAddModel={addModel}
            onAddProvider={() => setPickerOpen(true)}
          />

          {/* Right: detail */}
          <div className="models-config-detail" style={{ flex: 1, overflowY: "auto", padding: 20 }}>
            {loading ? null : detailContent ?? (
              <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 13 }}>
                Select a provider or model
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="models-config-footer" style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10, padding: "10px 18px", borderTop: "1px solid var(--border)", flexShrink: 0 }}>
          {saveError ? (
            <span style={{ fontSize: 12, color: "#f87171", flex: 1 }}>{saveError}</span>
          ) : saveBlocked ? (
            <span style={{ fontSize: 12, color: "#f87171", flex: 1 }}>{saveBlockedReason}</span>
          ) : saveNotice ? (
            <span style={{ fontSize: 12, color: "var(--text-muted)", flex: 1 }}>{saveNotice}</span>
          ) : null}
          <button onClick={handleCancel} style={{ padding: "6px 14px", background: "none", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", cursor: "pointer", fontSize: 13 }}>
            Cancel
          </button>
          <button onClick={handleSave} disabled={saving || savedOk || saveBlocked} style={{
            position: "relative",
            padding: "6px 16px",
            minWidth: 92,
            background: savedOk ? "#16a34a" : (saving || saveBlocked) ? "var(--bg-panel)" : "var(--accent)",
            border: "none", borderRadius: 6,
            color: savedOk ? "#fff" : (saving || saveBlocked) ? "var(--text-muted)" : "#fff",
            cursor: (saving || savedOk || saveBlocked) ? "default" : "pointer", fontSize: 13, fontWeight: 600,
            display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
            transition: "background-color 0.2s ease, color 0.2s ease",
            animation: savedOk ? "saved-pop 0.45s ease" : undefined,
          }}>
            {savedOk && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
                style={{ strokeDasharray: 18, animation: "saved-check-draw 0.35s ease forwards", flexShrink: 0 }}>
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            <span>{savedOk ? "Saved" : saving ? "Saving…" : "Save"}</span>
          </button>
        </div>
      </div>
    </div>
    {pickerOpen && (
      <AddProviderPicker
        apiKeyProviders={apiKeyProviders}
        onSelectApiKey={(id) => setSelection({ type: "apikey", providerId: id })}
        onOpenWizard={(presetId) => { setWizardPresetId(presetId); setWizardOpen(true); }}
        onDiscover={() => setDiscoverOpen(true)}
        onClose={() => setPickerOpen(false)}
      />
    )}
    {discoverOpen && (
      <DiscoverModelsDialog
        existingProviders={config.providers ?? {}}
        onImport={importDiscoveredProvider}
        onClose={() => setDiscoverOpen(false)}
      />
    )}
    {wizardOpen && (
      <ModelWizard
        existingProviders={config.providers ?? {}}
        initialPresetId={wizardPresetId}
        onImport={importDiscoveredProvider}
        onClose={() => setWizardOpen(false)}
      />
    )}
    </>
  );
}
