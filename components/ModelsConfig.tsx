"use client";

import { useState, useEffect, useCallback, useRef } from "react";
// Color icons (have their own fill colors — no background needed)
import {
  AnthropicIcon, OpenAIIcon, GoogleIcon, DeepSeekIcon, GroqIcon, MistralIcon,
  MoonshotIcon, MinimaxIcon, FireworksIcon, HuggingFaceIcon, CerebrasIcon,
  OpenRouterIcon, XAIIcon, CloudflareIcon, VercelIcon, GithubCopilotIcon,
  AwsIcon, AzureIcon, KimiIcon, QwenIcon, ZhipuIcon, CohereIcon,
  PerplexityIcon, TogetherIcon, GrokIcon,
} from "@/components/ProviderIcons";

type IconComponent = React.ComponentType<{ size?: number | string; style?: React.CSSProperties }>;

// hasColor=true → Color icon (self-colored SVG, no wrapper)
// hasColor=false → Mono icon (rendered with currentColor, inherits theme text color)
import {
  DEFAULT_PROVIDER_API,
  INPUT_CAPABILITIES,
  hasDeepseekCompat,
  reasoningValueFor,
  setDeepseekCompat,
  toggleInputCapability,
  withGpt5ResponsesDefaults,
  withModelIdDefaults,
} from "@/lib/models-config-model";
import { THINKING_LEVELS, type ThinkingLevel } from "@/lib/thinking-levels";
import {
  addHeaderRemoval,
  blankSecretsForBaseline,
  headerRemovalPayload,
  stripEmptyHeaderValues,
  type HeaderRemoval,
} from "@/lib/models-config-header-draft";
// 「凭据配没配」的唯一判定（服务端脱敏/合并用的是同一个函数）。纯模块，无 SDK / 文件系统依赖。
import { isSecretConfigured } from "@/lib/models-config-secrets";

const PROVIDER_ICONS: Record<string, { Icon: IconComponent; hasColor: boolean }> = {
  "anthropic":              { Icon: AnthropicIcon,        hasColor: false },
  "openai":                 { Icon: OpenAIIcon,           hasColor: false },
  "openai-codex":           { Icon: OpenAIIcon,           hasColor: false },
  "google":                 { Icon: GoogleIcon,      hasColor: true },
  "google-vertex":          { Icon: GoogleIcon,      hasColor: true },
  "deepseek":               { Icon: DeepSeekIcon,    hasColor: true },
  "groq":                   { Icon: GroqIcon,             hasColor: false },
  "mistral":                { Icon: MistralIcon,     hasColor: true },
  "moonshotai":             { Icon: MoonshotIcon,         hasColor: false },
  "moonshotai-cn":          { Icon: MoonshotIcon,         hasColor: false },
  "moonshot":               { Icon: MoonshotIcon,         hasColor: false },
  "minimax":                { Icon: MinimaxIcon,     hasColor: true },
  "minimax-cn":             { Icon: MinimaxIcon,     hasColor: true },
  "fireworks":              { Icon: FireworksIcon,   hasColor: true },
  "huggingface":            { Icon: HuggingFaceIcon, hasColor: true },
  "cerebras":               { Icon: CerebrasIcon,    hasColor: true },
  "openrouter":             { Icon: OpenRouterIcon,       hasColor: false },
  "xai":                    { Icon: XAIIcon,              hasColor: false },
  "cloudflare-ai-gateway":  { Icon: CloudflareIcon,  hasColor: true },
  "cloudflare-workers-ai":  { Icon: CloudflareIcon,  hasColor: true },
  "vercel-ai-gateway":      { Icon: VercelIcon,           hasColor: false },
  "github-copilot":         { Icon: GithubCopilotIcon,    hasColor: false },
  "amazon-bedrock":         { Icon: AwsIcon,         hasColor: true },
  "azure-openai-responses": { Icon: AzureIcon,       hasColor: true },
  "kimi-coding":            { Icon: KimiIcon,        hasColor: true },
  "qwen":                   { Icon: QwenIcon,        hasColor: true },
  "zai":                    { Icon: ZhipuIcon,       hasColor: true },
  "cohere":                 { Icon: CohereIcon,      hasColor: true },
  "perplexity":             { Icon: PerplexityIcon,  hasColor: true },
  "together":               { Icon: TogetherIcon,    hasColor: true },
  "grok":                   { Icon: GrokIcon,             hasColor: false },
};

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

interface ModelEntry {
  id: string;
  name?: string;
  api?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  /** 请求头：值语义与 provider 级 `apiKey` 相同（SDK 会按 apiKey 规则解析），
   *  所以 GET 回来时值一律是 `""`（键保留）。 */
  headers?: Record<string, string>;
  cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  compat?: Record<string, unknown>;
}

interface DiscoveredModel {
  id: string;
  name: string;
  ownedBy: string;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
}

interface ProviderEntry {
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  models?: ModelEntry[];
  modelOverrides?: Record<string, unknown>;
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
}> {
  const res = await fetch("/api/models-config", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as ModelsConfigResponse;
  const apiKeyConfigured = data.apiKeyConfigured ?? {};
  const headersConfiguredProvider = data.headersConfiguredProvider ?? {};
  const configError = typeof data.configError === "string" && data.configError ? data.configError : null;
  const config: ModelsJson = { ...data, providers: data.providers ?? {} };
  // UI 专用键不能留在 config 里（否则会被原样 PUT 回磁盘）。
  delete (config as ModelsConfigResponse).apiKeyConfigured;
  delete (config as ModelsConfigResponse).headersConfigured;
  delete (config as ModelsConfigResponse).headersConfiguredProvider;
  delete (config as ModelsConfigResponse).configError;
  // configError 单独返回：解析失败时编辑器显示空配置，但必须让用户知道「保存会被拒绝」。
  return { config, apiKeyConfigured, headersConfiguredProvider, configError };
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

/** provider 行凭据点的三种结果：已配置 / 明确未配置 / 无从判断（不画点）。 */
type CredentialDot = "configured" | "missing" | null;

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
  | { phase: "error"; message: string; latencyMs?: number; status?: number };

type Selection =
  | { type: "provider"; name: string }
  | { type: "model"; providerName: string; index: number }
  | { type: "oauth"; providerId: string }
  | { type: "apikey"; providerId: string };

type DiscoverState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "success"; endpoint: string; models: DiscoveredModel[]; piModels: ModelEntry[] }
  | { phase: "error"; message: string };

const API_OPTIONS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] as const;

// ── Form field helpers ────────────────────────────────────────────────────────

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 500 }}>{label}</label>
      {children}
    </div>
  );
}

const inputStyle = {
  padding: "6px 9px",
  background: "var(--bg-panel)",
  border: "1px solid var(--border)",
  borderRadius: 5,
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
  width: "100%",
  boxSizing: "border-box" as const,
};

function TextInput({ value, onChange, placeholder, mono }: { value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean }) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
    style={{ ...inputStyle, fontFamily: mono ? "var(--font-mono)" : "inherit" }} />;
}

function SecretTextInput({
  value,
  onChange,
  placeholder,
  mono,
  onKeyDown,
  autoComplete = "off",
  spellCheck = false,
  style,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  autoComplete?: string;
  spellCheck?: boolean;
  style?: React.CSSProperties;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!value) setVisible(false);
  }, [value]);

  return (
    <div style={{ position: "relative", width: "100%", ...style }}>
      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        style={{ ...inputStyle, paddingRight: 34, fontFamily: mono ? "var(--font-mono)" : "inherit" }}
        autoComplete={autoComplete}
        spellCheck={spellCheck}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide API key" : "Show API key"}
        title={visible ? "Hide API key" : "Show API key"}
        style={{
          position: "absolute",
          right: 5,
          top: "50%",
          transform: "translateY(-50%)",
          width: 24,
          height: 24,
          padding: 0,
          border: "none",
          background: "transparent",
          color: "var(--text-dim)",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {visible ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C7 20 2.73 16.89 1 12a18.45 18.45 0 0 1 5.06-6.94" />
            <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c5 0 9.27 3.11 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <path d="M14.12 14.12A3 3 0 0 1 9.88 9.88" />
            <path d="M1 1l22 22" />
          </svg>
        ) : (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}

function NumInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <input type="number" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} style={inputStyle} />;
}

function Select({ value, onChange, options, required }: { value: string; onChange: (v: string) => void; options: readonly string[]; required?: boolean }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      style={{ ...inputStyle, color: value ? "var(--text)" : "var(--text-dim)" }}>
      {!required && <option value="">— inherit / none —</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: "var(--text-muted)" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}
        style={{ width: 13, height: 13, accentColor: "var(--accent)", cursor: "pointer" }} />
      {label}
    </label>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 2 }}>{children}</div>;
}

// ── Request headers editor ────────────────────────────────────────────────────

/** 一行 header 的本地状态。`uid` 是稳定身份，与名字无关（见 `HeaderRowsEditor`）。 */
interface HeaderRow {
  uid: number;
  name: string;
  value: string;
}

/** headers 的「内容与顺序」指纹，用来区分“本地输入回流”和“外部基线变了”。 */
function headersSignature(headers: Record<string, string> | undefined): string {
  return JSON.stringify(Object.entries(headers ?? {}));
}

/**
 * 「高级」折叠区。默认收起（不加重整页的视觉层级），已有内容时默认展开。
 */
function AdvancedSection({ label, summary, defaultOpen = false, children }: {
  label: string;
  summary?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{
          display: "flex", alignItems: "center", gap: 6, padding: 0,
          background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer",
          fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase",
        }}
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
          style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform 0.12s" }}>
          <polyline points="9 18 15 12 9 6" />
        </svg>
        {label}
        {summary && (
          <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0, color: "var(--text-dim)" }}>{summary}</span>
        )}
      </button>
      {open && <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>{children}</div>}
    </div>
  );
}

/**
 * `models.json` 的 `headers` 行编辑器（provider / model 两级共用同样的形状）。
 *
 * 凭据是写-only：GET 回来每个值都是 `""`（键与数量保留），所以**行本身**（有哪些名字）才是
 * 「保留哪些 header」的信号，值只是可选的覆盖：
 * - 值留空 → 保存时按 header 名从磁盘恢复原值。占位符是**逐行**判断的（`savedNamesRef`：
 *   该行名字在挂载/外部重建时的基线里出现过才显示「已保存，留空保持不变」），
 *   新加的空行不会被说成「已保存」；
 * - 值非空 → 覆盖；
 * - 删除行 → 记一条墓碑（`HeaderRemoval`），保存时随 `headersRemoved` 提交，服务端把该 header
 *   从 models.json 里真的删掉。只有**基线里本来就有的名字**才记墓碑：新增后又删掉的行磁盘上
 *   从没出现过，删它没有意义。
 *
 * `configured`（服务端 `headersConfiguredProvider`）**只**用于底部那行「磁盘上已有保存的 header
 * 值」提示，不参与占位符判断：它是 provider 粒度的布尔，任意一行有值就会让所有空行都声称「已保存」。
 *
 * 行用本地自增 `uid` 作稳定身份（渲染 key 为 `下标:uid`）：若直接用 header 名当 key，在名字输入框
 * 里每敲一个字都会换 key → React 重挂载输入框 → 光标丢失。本地行状态只在“外部 headers 变了”时
 * 重建（保存後基线回填、或父组件换了对象），所以删除/新增不会打乱正在编辑的行。
 */
function HeaderRowsEditor({
  headers,
  onChange,
  configured,
  onRemoved,
}: {
  headers: Record<string, string> | undefined;
  onChange: (next: Record<string, string>) => void;
  /** 磁盘上是否已存了非空 header 值（GET 只给布尔，值不回显）。**只**控制底部提示文案。 */
  configured: boolean;
  /** 用户删掉了基线里存在的 header 行 → 给父组件记墓碑（保存时真的删掉它）。 */
  onRemoved?: (name: string) => void;
}) {
  const uidRef = useRef(0);
  const makeRows = useCallback((source: Record<string, string> | undefined): HeaderRow[] => (
    Object.entries(source ?? {}).map(([name, value]) => ({
      uid: ++uidRef.current,
      name,
      value: typeof value === "string" ? value : "",
    }))
  ), []);
  const [rows, setRows] = useState<HeaderRow[]>(() => makeRows(headers));
  // 上一次吐给父组件的指纹：回流（父组件把一样的对象写回来）不算“外部变化”，否则每次
  // 按键都会重建行对象 —— 值是回来了，但光标位置和正在输入的字符会被打断。
  const lastEmittedRef = useRef<string>(headersSignature(headers));
  // 挂载/外部重建时就已经存在的 header 名 = 磁盘上确实存过的（GET 会把它们的值脱敏成 "")。
  // 用它算占位符：用户新加的行（值还空）不该显示“已保存”。
  const savedNamesRef = useRef<Set<string>>(new Set(Object.keys(headers ?? {})));

  useEffect(() => {
    const signature = headersSignature(headers);
    if (signature === lastEmittedRef.current) return;
    lastEmittedRef.current = signature;
    savedNamesRef.current = new Set(Object.keys(headers ?? {}));
    setRows(makeRows(headers));
  }, [headers, makeRows]);

  const emit = useCallback((nextRows: HeaderRow[]) => {
    setRows(nextRows);
    const next: Record<string, string> = {};
    for (const row of nextRows) {
      const name = row.name.trim();
      // 名字为空的行还不算 header（同时避开 models.json 里出现空 header 名）。
      if (!name) continue;
      next[name] = row.value;
    }
    lastEmittedRef.current = headersSignature(next);
    onChange(next);
  }, [onChange]);

  const updateRow = (uid: number, patch: Partial<HeaderRow>) => {
    const previous = rows.find((row) => row.uid === uid);
    emit(rows.map((row) => (row.uid === uid ? { ...row, ...patch } : row)));
    // 改名 = 删掉旧名字 + 新增新名字。旧名字若在基线里也要记墓碑，否则服务端按名把旧 header
    // 恢复回磁盘，一次请求就带两个认证头（改回同名时墓碑会因名字又出现而失效）。
    // 只有**新名字填了值**才这么做：值不回显，空值改名的语义是「我不知道新名字的值」，
    // 这时删掉旧 header 会静默丢凭据，宁可先留着（空值行本来也不会落盘）。
    if (patch.name === undefined) return;
    const oldName = previous?.name.trim() ?? "";
    if (!oldName || oldName === patch.name.trim()) return;
    if (!isSecretConfigured(previous?.value)) return;
    if (savedNamesRef.current.has(oldName)) onRemoved?.(oldName);
  };
  const removeRow = (uid: number) => {
    const row = rows.find((item) => item.uid === uid);
    emit(rows.filter((item) => item.uid !== uid));
    const name = row?.name.trim() ?? "";
    // 只给「基线里本来就有」的名字记墓碑：新加的空行删掉不影响磁盘。
    if (name && savedNamesRef.current.has(name)) onRemoved?.(name);
  };
  const addRow = () => setRows((prev) => [...prev, { uid: ++uidRef.current, name: "", value: "" }]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {rows.map((row, index) => (
        <div key={`${index}:${row.uid}`} style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input
            value={row.name}
            onChange={(e) => updateRow(row.uid, { name: e.target.value })}
            placeholder="Header-Name"
            spellCheck={false}
            autoComplete="off"
            style={{ ...inputStyle, flex: "1 1 38%", minWidth: 0, fontFamily: "var(--font-mono)" }}
          />
          <div style={{ flex: "1 1 62%", minWidth: 0 }}>
            <SecretTextInput
              value={row.value}
              onChange={(v) => updateRow(row.uid, { value: v })}
              placeholder={savedNamesRef.current.has(row.name.trim()) ? "已保存，留空保持不变" : "value"}
              mono
            />
          </div>
          <button
            type="button"
            onClick={() => removeRow(row.uid)}
            aria-label={`删除 header ${row.name || index + 1}`}
            title="从配置里移除该 header（保存后生效）"
            style={{
              flexShrink: 0, width: 24, height: 24, padding: 0,
              background: "none", border: "1px solid var(--border)", borderRadius: 4,
              color: "var(--text-dim)", cursor: "pointer", fontSize: 13, lineHeight: 1,
              display: "flex", alignItems: "center", justifyContent: "center",
            }}
          >
            ×
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          onClick={addRow}
          style={{
            padding: "3px 9px", background: "none", border: "1px solid var(--border)",
            borderRadius: 4, color: "var(--text-muted)", cursor: "pointer", fontSize: 11,
          }}
        >
          + 添加 header
        </button>
      </div>
      {/* 三条都是实测口径（见 `lib/models-config-header-draft.ts` 与 `mergeHeaders`）：不要再说
          「服务端按名合并所以删不掉」—— 现在删行有墓碑，保存后真的会删。
          这行只在磁盘上确实存过值（`configured`）时出现；占位符本身是逐行判断的（`savedNamesRef`）。 */}
      {configured && (
        <span style={{ fontSize: 10, color: "var(--text-dim)" }}>
          磁盘上已有保存的 header 值（不回显，留空即沿用）。
        </span>
      )}
      <span style={{ fontSize: 10, color: "var(--text-dim)", lineHeight: 1.5 }}>
        1. 值留空 = 沿用磁盘上已保存的值（磁盘上有值就会照旧发送）。<br />
        2. 删除整行 = 保存后从 models.json 移除该 header（不再发送）。<br />
        3. 值必须是字面量：<code style={{ fontFamily: "var(--font-mono)" }}>$ENV_VAR</code> /{" "}
        <code style={{ fontFamily: "var(--font-mono)" }}>!shell-command</code>{" "}
        在「探测模型」里不会被解析（「测试连接」走 SDK 才会）。
      </span>
    </div>
  );
}

// ── Provider detail ───────────────────────────────────────────────────────────

/**
 * 把用户配置里的名字压成一行再塞进 `window.confirm`（纯文本，但换行能构造多段式文案），
 * 同时限制长度，避免超长 id 把对话框撑爆。
 */
function flattenConfirmLabel(value: unknown): string {
  return String(value ?? "").replace(/[\r\n]+/g, " ").slice(0, 60);
}

/**
 * 键序无关的 JSON 序列化，专用于 dirty 判断 / 保存基线。
 *
 * 保存后会从磁盘回读基线，而服务端 sanitize 会重建对象（过滤空 id、给 cost 补键），
 * 键序可能与编辑器里的不一致；直接 `JSON.stringify` 比较会把这当成「有未保存改动」。
 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort().filter((key) => obj[key] !== undefined);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function ProviderDetail({ name, provider, onChange, onRename, onDelete, apiKeyConfigured, providerHeadersConfigured, onHeaderRemoved, isFreshlyAdded }: {
  name: string; provider: ProviderEntry;
  onChange: (p: ProviderEntry) => void;
  /** 重命名；返回错误文案（例如重名）时不改动配置。 */
  onRename: (n: string) => string | null;
  onDelete: () => void;
  /** 磁盘上该 provider 是否已存了 apiKey（GET 已脱敏，只能知道布尔值）。 */
  apiKeyConfigured?: boolean;
  /** 磁盘上该 provider 的 **provider 级** headers 是否有非空值（model 级不算）。 */
  providerHeadersConfigured?: boolean;
  /** 用户删掉了一条基线里的 header 行 → 交给上层记墓碑（保存时提交 `headersRemoved`）。 */
  onHeaderRemoved?: (name: string) => void;
  /** 本次编辑里新加的 provider（用于提示「名字下已有旧凭据」）。 */
  isFreshlyAdded?: boolean;
}) {
  const [editingName, setEditingName] = useState(name);
  const [renameError, setRenameError] = useState<string | null>(null);
  useEffect(() => { setEditingName(name); setRenameError(null); }, [name]);
  const set = <K extends keyof ProviderEntry>(k: K, v: ProviderEntry[K]) => onChange({ ...provider, [k]: v });

  useEffect(() => {
    if (!provider.api) onChange({ ...provider, api: "openai-completions" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.api]);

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
      </Field>

      <Field label="API Key">
        {/* 凭据是写-only：GET 不回传 key，所以这里永远是空输入框 + 占位符。
            留空保存 = 沿用磁盘上的现值（服务端 mergeModelsConfigSecrets 负责）。 */}
        <SecretTextInput value={provider.apiKey ?? ""} onChange={(v) => set("apiKey", v)}
          placeholder={apiKeyConfigured ? "已保存，留空保持不变" : "ENV_VAR_NAME, !shell-command, or literal key"} mono />
        <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
          Prefix with <code style={{ fontFamily: "var(--font-mono)" }}>!</code> to run a shell command, or use an env var name
        </span>
        {apiKeyConfigured && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
            已保存的 key 不会回显；<strong style={{ fontWeight: 600 }}>留空不会删除已有 key</strong>（保存时沿用磁盘上的现值）。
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
    </div>
  );
}

// ── ThinkingLevelMap editor ───────────────────────────────────────────────────

const LEVEL_COLORS: Record<ThinkingLevel, string> = {
  off:     "var(--text-dim)",
  minimal: "#6b7280",
  low:     "#60a5fa",
  medium:  "#a78bfa",
  high:    "#f472b6",
  xhigh:   "#fb923c",
  max:     "#facc15",
};

function ThinkingLevelMapEditor({
  value,
  onChange,
}: {
  value: Record<string, string | null> | undefined;
  onChange: (v: Record<string, string | null> | undefined) => void;
}) {
  const map = value ?? {};

  const setLevel = (level: ThinkingLevel, entry: string | null | "omit") => {
    const next = { ...map };
    if (entry === "omit") {
      delete next[level];
    } else {
      next[level] = entry;
    }
    onChange(Object.keys(next).length ? next : undefined);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {THINKING_LEVELS.map((level) => {
        const raw = map[level];
        const state: "omit" | "null" | "string" =
          !(level in map) ? "omit" : raw === null ? "null" : "string";
        const strVal = typeof raw === "string" ? raw : "";
        const color = LEVEL_COLORS[level];

        const btnBase: React.CSSProperties = {
          padding: "4px 10px",
          fontSize: 10,
          border: "none",
          cursor: "pointer",
          fontWeight: 400,
          transition: "background 0.1s, color 0.1s",
          whiteSpace: "nowrap",
          background: "var(--bg-panel)",
          color: "var(--text-dim)",
        };
        const btnActive: React.CSSProperties = {
          background: "var(--accent)",
          color: "#fff",
          fontWeight: 600,
        };
        const btnActiveDisabled: React.CSSProperties = {
          background: "#ef4444",
          color: "#fff",
          fontWeight: 600,
        };

        return (
          <div
            key={level}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "5px 4px",
              borderRadius: 6,
              background: "transparent",
              border: "1px solid transparent",
            }}
          >
            {/* Level badge */}
            <div style={{ display: "flex", alignItems: "center", gap: 5, width: 68, flexShrink: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0, opacity: state === "null" ? 0.3 : 1 }} />
              <span style={{
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                color: state === "null" ? "var(--text-dim)" : "var(--text-muted)",
                textDecoration: state === "null" ? "line-through" : "none",
              }}>
                {level}
              </span>
            </div>

            {/* Default + Disabled buttons */}
            <div style={{ display: "flex", borderRadius: 5, border: "1px solid var(--border)", overflow: "hidden", flexShrink: 0 }}>
              <button
                onClick={() => setLevel(level, "omit")}
                style={{ ...btnBase, ...(state === "omit" ? btnActive : {}) }}
              >
                Default
              </button>
              <button
                onClick={() => setLevel(level, null)}
                style={{ ...btnBase, borderLeft: "1px solid var(--border)", ...(state === "null" ? btnActiveDisabled : {}) }}
              >
                Disabled
              </button>
            </div>

            {/* Custom button + input fused */}
            <div style={{ display: "flex", borderRadius: 5, border: `1px solid ${state === "string" ? "var(--accent)" : "var(--border)"}`, overflow: "hidden", transition: "border-color 0.1s" }}>
              <button
                onClick={() => setLevel(level, strVal || level)}
                style={{ ...btnBase, ...(state === "string" ? btnActive : {}), borderRight: "1px solid var(--border)", flexShrink: 0 }}
              >
                Custom
              </button>
              <input
                value={strVal}
                onChange={(e) => setLevel(level, e.target.value)}
                onFocus={() => { if (state !== "string") setLevel(level, strVal || level); }}
                placeholder={level}
                maxLength={10}
                style={{
                  width: "12ch",
                  background: state === "string" ? "var(--bg)" : "var(--bg-panel)",
                  border: "none",
                  outline: "none",
                  color: state === "string" ? "var(--text)" : "var(--text-dim)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  padding: "4px 7px",
                  transition: "background 0.1s, color 0.1s",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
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
  const costVal = (k: keyof NonNullable<ModelEntry["cost"]>) => model.cost?.[k] !== undefined ? String(model.cost[k]) : "";
  const setCost = (k: keyof NonNullable<ModelEntry["cost"]>, v: string) => {
    const n = parseFloat(v);
    onChange({ ...model, cost: { ...(model.cost ?? {}), [k]: isNaN(n) ? undefined : n } });
  };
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
    return ["Failed", ...meta, testState.message].filter(Boolean).join(" · ");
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
      };
      if (!res.ok || !d.ok) {
        setTestState({
          phase: "error",
          message: d.error ?? `HTTP ${res.status}`,
          latencyMs: d.latencyMs,
          status: d.status,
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
              // text 是模型必填能力：取消勾选时自动勾回，不写脏数据；未知的 input 值由 toggleInputCapability 保留
              onChange={(v) => { if (cap === "text") return; set("input", toggleInputCapability(model.input, cap, v)); }}
            />
          ))}
        </div>
      </Field>

      {model.reasoning && (
        <>
          <Check
            label="DeepSeek thinking compat"
            checked={hasDeepseekCompat(model)}
            onChange={(v) => onChange(setDeepseekCompat(model, v))}
          />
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
          <NumInput value={model.contextWindow !== undefined ? String(model.contextWindow) : ""}
            onChange={(v) => set("contextWindow", v ? parseInt(v) : undefined)} placeholder="128000" />
        </Field>
        <Field label="Max output tokens">
          <NumInput value={model.maxTokens !== undefined ? String(model.maxTokens) : ""}
            onChange={(v) => set("maxTokens", v ? parseInt(v) : undefined)} placeholder="16384" />
        </Field>
      </div>

      <div>
        <SectionTitle>Cost (per million tokens)</SectionTitle>
        <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 8 }}>
          {(["input", "output", "cacheRead", "cacheWrite"] as const).map((k) => (
            <Field key={k} label={k}>
              <NumInput value={costVal(k)} onChange={(v) => setCost(k, v)} placeholder="0" />
            </Field>
          ))}
        </div>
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

// ── Provider icon ─────────────────────────────────────────────────────────────

function ProviderIcon({ id, size }: { id: string; size: number }) {
  const pi = PROVIDER_ICONS[id];
  if (!pi) return null;
  // Color icons: self-colored SVG, no wrapper needed
  if (pi.hasColor) return <pi.Icon size={size} />;
  // Mono icons: use currentColor so they adapt to light/dark theme
  return <pi.Icon size={size} style={{ color: "var(--text-muted)" }} />;
}

// ── Add provider picker ───────────────────────────────────────────────────────

interface AddProviderPickerProps {
  oauthProviders: OAuthProvider[];
  apiKeyProviders: ApiKeyProvider[];
  onSelectOAuth: (id: string) => void;
  onSelectApiKey: (id: string) => void;
  onAddCustom: () => void;
  onDiscover: () => void;
  onClose: () => void;
}

function AddProviderPicker({
  oauthProviders, apiKeyProviders,
  onSelectOAuth, onSelectApiKey, onAddCustom, onDiscover, onClose,
}: AddProviderPickerProps) {
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setTimeout(() => inputRef.current?.focus(), 30); }, []);

  const q = search.trim().toLowerCase();

  const availableOAuth = oauthProviders.filter((p) => !p.loggedIn && (!q || p.name.toLowerCase().includes(q)));
  const availableApiKey = apiKeyProviders.filter((p) => !p.configured && (!q || p.displayName.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)));
  const showCustom = !q || "custom".includes(q) || "openai-compatible".includes(q) || "anthropic-compatible".includes(q);
  const showDiscover = !q || "discover".includes(q) || "base url".includes(q) || "model import".includes(q);

  const totalCount = availableOAuth.length + availableApiKey.length + (showCustom ? 1 : 0) + (showDiscover ? 1 : 0);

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
                  onClick={() => { onAddCustom(); onClose(); }}
                  style={cardStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>OpenAI / Anthropic compatible</div>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>Custom endpoint format</div>
                  </div>
                  <span style={{ width: 26, height: 26, borderRadius: 5, background: "var(--bg-hover)", border: "1px dashed var(--border)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)" }}>
                      <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </span>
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

              {availableOAuth.length > 0 && (
                <div style={{ gridColumn: "1 / -1", paddingTop: showCustom ? 6 : 0, fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>Subscriptions</div>
              )}
              {availableOAuth.map((p) => (
                <button key={p.id} onClick={() => { onSelectOAuth(p.id); onClose(); }}
                  style={cardStyle}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--bg-panel)"; }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>OAuth</div>
                  </div>
                  <ProviderIcon id={p.id} size={28} />
                </button>
              ))}

              {availableApiKey.length > 0 && (
                <div style={{ gridColumn: "1 / -1", paddingTop: availableOAuth.length > 0 ? 6 : 0, fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>API Key</div>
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
  const discover = useCallback(async () => {
    const trimmedBaseUrl = baseUrl.trim();
    if (!trimmedBaseUrl || state.phase === "loading") return;
    setState({ phase: "loading" });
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
      setSelected(new Set(d.piModels.map((m) => m.id)));
    } catch (error) {
      setState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [apiKey, baseUrl, providerName, state.phase]);

  const success = state.phase === "success" ? state : null;
  const selectedCount = selected.size;
  const canImport = Boolean(success && providerName.trim() && selectedCount > 0);

  const importSelected = () => {
    if (!success || !canImport) return;
    const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    const trimmedApiKey = apiKey.trim();
    // 只按 baseUrl 认「同一个端点」：apiKey 在 UI 里已经脱敏成常量空串（无区分能力），
    // 继续比较它等于永不命中，会为同一个端点建出重复 provider。
    // 同一 baseUrl 命中多个时取第一个（Object.entries 顺序 = models.json 键序）。
    const matched = Object.entries(existingProviders).find(([, provider]) =>
      (provider.baseUrl ?? "").replace(/\/+$/, "") === normalizedBaseUrl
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
    onClose();
  };

  const toggleAll = () => {
    if (!success) return;
    if (selected.size === success.piModels.length) {
      setSelected(new Set());
      return;
    }
    setSelected(new Set(success.piModels.map((m) => m.id)));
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
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div style={{ width: 880, maxWidth: "calc(100vw - 32px)", height: "min(78vh, calc(100vh - 32px))", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, display: "flex", flexDirection: "column", boxShadow: "0 8px 32px rgba(0,0,0,0.22)", overflow: "hidden" }}>
        <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>Discover models</div>
            <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 2 }}>Fetch model catalog from a Base URL and import selected models.</div>
          </div>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "2px 6px" }}>×</button>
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
              </div>
              <div style={{ flex: 1, overflow: "auto" }}>
                {success.piModels.map((model, index) => {
                  const remote = success.models[index];
                  const checked = selected.has(model.id);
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
                        <div style={{ fontSize: 10, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{remote?.ownedBy ?? "unknown"}</div>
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
          <span style={{ fontSize: 11, color: "var(--text-dim)" }}>{selectedCount} selected</span>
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
   * 重命名后「新名 → 磁盘上的旧名」。
   *
   * 凭据写-only 之后，浏览器手里没有 key，保存时只能靠名字取回磁盘原值；而重命名恰恰让
   * 名字对不上（`mergeModelsConfigSecrets` 按新名去旧配置里找不到 → key 静默丢失）。
   * 这份映射随 PUT 一起提交，服务端按旧名找回原值。保存成功后清空，不重复提交。
   * 同时重命名多个 provider 时会各占一条（UI 一次只重命名一个，所以正常只有一条）。
   */
  const [apiKeyFrom, setApiKeyFrom] = useState<Record<string, string> | null>(null);
  // 本次编辑里新加（或删后重建）的 provider 名：用于「该名字下已有保存的凭据」提示。
  const [freshProviderNames, setFreshProviderNames] = useState<Record<string, true>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [oauthProviders, setOauthProviders] = useState<OAuthProvider[]>([]);
  const [apiKeyProviders, setApiKeyProviders] = useState<ApiKeyProvider[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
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

  useEffect(() => {
    fetchModelsConfig()
      .then(({ config: loaded, apiKeyConfigured: configured, headersConfiguredProvider: configuredHeaders, configError: loadError }) => {
        savedSnapshotRef.current = stableJson(loaded);
        setConfig(loaded);
        setApiKeyConfigured(configured);
        setHeadersConfiguredProvider(configuredHeaders);
        setConfigError(loadError);
        // 重新载入 = 新的磁盘基线，之前的重命名别名与删除墓碑都不再成立。
        setApiKeyFrom(null);
        setHeaderRemovals([]);
        setFreshProviderNames({});
        const keys = Object.keys(loaded.providers ?? {});
        if (keys.length > 0) setSelection({ type: "provider", name: keys[0] });
      })
      .catch(() => {
        savedSnapshotRef.current = stableJson({ providers: {} });
        setConfig({ providers: {} });
        setApiKeyConfigured({});
        setHeadersConfiguredProvider({});
        setHeaderRemovals([]);
        setConfigError("无法读取 models.json，请检查服务端日志");
      })
      .finally(() => setLoading(false));
    loadOAuthProviders();
    loadApiKeyProviders();
  }, [loadOAuthProviders, loadApiKeyProviders]);

  const addCustomProvider = useCallback(() => {
    let finalName = "new-provider";
    let n = 1;
    while (config.providers?.[finalName]) finalName = `new-provider-${n++}`;
    setConfig((prev) => ({ ...prev, providers: { ...(prev.providers ?? {}), [finalName]: { api: "openai-completions" } } }));
    setFreshProviderNames((prev) => ({ ...prev, [finalName]: true }));
    setSelection({ type: "provider", name: finalName });
  }, [config.providers]);

  const updateProvider = useCallback((name: string, p: ProviderEntry) => {
    setConfig((prev) => ({ ...prev, providers: { ...(prev.providers ?? {}), [name]: p } }));
  }, []);

  const renameProvider = useCallback((oldName: string, newName: string): string | null => {
    if (newName === oldName) return null;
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
    setConfig((prev) => {
      const providers = { ...(prev.providers ?? {}) };
      delete providers[name];
      return { ...prev, providers };
    });
    setConfig((prev) => {
      const remaining = Object.keys(prev.providers ?? {});
      setSelection(remaining.length > 0 ? { type: "provider", name: remaining[0] } : null);
      return prev;
    });
  }, []);

  const addModel = useCallback((providerName: string) => {
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? []), { id: "" }];
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
    setConfig((prev) => {
      const idx = (prev.providers?.[providerName]?.models?.length ?? 1) - 1;
      setSelection({ type: "model", providerName, index: idx });
      return prev;
    });
  }, []);

  const updateModel = useCallback((providerName: string, index: number, m: ModelEntry) => {
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      models[index] = m;
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models } } };
    });
  }, []);

  const removeModel = useCallback((providerName: string, index: number) => {
    const label = flattenConfirmLabel(config.providers?.[providerName]?.models?.[index]?.id || "new model");
    if (!window.confirm(`删除模型「${label}」？\n保存后生效。`)) return;
    setConfig((prev) => {
      const provider = prev.providers?.[providerName] ?? {};
      const models = [...(provider.models ?? [])];
      models.splice(index, 1);
      return { ...prev, providers: { ...(prev.providers ?? {}), [providerName]: { ...provider, models: models.length ? models : undefined } } };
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
  const readBackSavedConfig = useCallback(async (
    fallback: { snapshot: string; configured: Record<string, boolean>; configuredHeaders: Record<string, boolean> },
  ): Promise<{ snapshot: string; configured: Record<string, boolean>; configuredHeaders: Record<string, boolean> }> => {
    try {
      const loaded = await fetchModelsConfig();
      return {
        snapshot: stableJson(loaded.config),
        configured: loaded.apiKeyConfigured,
        configuredHeaders: loaded.headersConfiguredProvider,
      };
    } catch {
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
    const extra: Record<string, unknown> = {};
    if (Object.keys(pendingAliases).length > 0) extra.apiKeyFrom = pendingAliases;
    if (pendingRemovals.length > 0) extra.headersRemoved = pendingRemovals;
    const payload = stableJson(config);
    try {
      const res = await fetch("/api/models-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: Object.keys(extra).length > 0 ? stableJson({ ...config, ...extra }) : payload,
      });
      const d = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || d.error) setSaveError(d.error ?? `HTTP ${res.status}`);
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
        const blanked = blankSecretsForBaseline(config, baseline, pendingAliases, pendingRemovals);
        // 保存后能确认的「已配置」= 原来就有 key + 本次刚输入的 key；
        // 从当前 provider 集合重建，删掉的 provider 不会留下陈旧的绿点。
        const configuredAfterSave: Record<string, boolean> = {};
        for (const [name, p] of Object.entries(config.providers ?? {})) {
          configuredAfterSave[name] = apiKeyConfigured[name] === true || isSecretConfigured(p?.apiKey);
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
          configured: configuredAfterSave,
          configuredHeaders: headersAfterSave,
        });
        savedSnapshotRef.current = readBack.snapshot;
        setConfigError(null);
        setApiKeyConfigured(readBack.configured);
        setHeadersConfiguredProvider(readBack.configuredHeaders);
        setConfig(blanked);
        // 别名已生效（key 已跟着改名落盘），清掉以免下次保存重复提交；
        // 墓碑同理：目标 header 已从磁盘删除，重复提交会在下次保存时无意义地再删一遍。
        setApiKeyFrom(null);
        setHeaderRemovals([]);
        setFreshProviderNames({});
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
  }, [config, apiKeyConfigured, apiKeyFrom, headersConfiguredProvider, headerRemovals, embedded, onClose, onSaved, readBackSavedConfig]);

  /** 有未保存改动时取消要先确认；embedded 模式只回滚编辑器，不把整个 SettingsDialog 关掉。 */
  const handleCancel = useCallback(() => {
    const dirty = stableJson(config) !== savedSnapshotRef.current;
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
  }, [config, embedded, onClose]);

  /**
   * 记一条删除墓碑（provider 级 → `modelId` 缺省；model 级 → 带该 model 的 id）。
   *
   * 只有「基线里本来就有这个名字」才记 —— 判断由 `HeaderRowsEditor` 用挂载时的键集合做，
   * 新加后又删掉的空行不会产生墓碑。
   */
  const recordHeaderRemoval = useCallback((provider: string, modelId: string | undefined, name: string) => {
    setHeaderRemovals((prev) => addHeaderRemoval(prev, provider, modelId, name));
  }, []);

  const providers = Object.entries(config.providers ?? {});
  const activeOAuth = oauthProviders.filter((p) => p.loggedIn);
  const activeApiKey = apiKeyProviders.filter((p) => p.configured);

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
          apiKeyConfigured={apiKeyConfigured[selection.name] === true}
          providerHeadersConfigured={headersConfiguredProvider[selection.name] === true}
          onHeaderRemoved={(headerName) => recordHeaderRemoval(selection.name, undefined, headerName)}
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
          ? (headerName) => recordHeaderRemoval(selection.providerName, model.id, headerName)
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

        {/* models.json 损坏：编辑照常，但保存会被服务端拒绝，必须提前说 */}
        {configError && (
          <div
            role="alert"
            style={{
              flexShrink: 0, padding: "6px 12px", fontSize: 12, lineHeight: "18px",
              background: "rgba(239,68,68,0.08)", borderBottom: "1px solid rgba(239,68,68,0.25)",
              color: "#ef4444",
            }}
          >
            {configError}
          </div>
        )}

        {/* Body */}
        <div className="models-config-body" style={{ flex: 1, display: "flex", overflow: "hidden" }}>

          {/* Left: tree */}
          <div className="models-config-tree" style={{ width: 210, borderRight: "1px solid var(--border)", display: "flex", flexDirection: "column", flexShrink: 0, background: "var(--bg-panel)" }}>
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 6px" }}>
              {/* Active OAuth subscriptions */}
              {activeOAuth.map((p) => {
                const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
                return (
                  <div
                    key={p.id}
                    onClick={() => setSelection({ type: "oauth", providerId: p.id })}
                    style={{ display: "flex", alignItems: "center", gap: 7, padding: "5px 8px", borderRadius: 5, cursor: "pointer", background: isSelected ? "var(--bg-selected)" : "none" }}
                    onMouseEnter={(e) => { if (!isSelected) e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { if (!isSelected) e.currentTarget.style.background = "none"; }}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <span style={{ fontSize: 12, color: "var(--text)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                  </div>
                );
              })}

              {/* Active API key providers */}
              {activeApiKey.map((p) => {
                const isSelected = selection?.type === "apikey" && selection.providerId === p.id;
                return (
                  <div
                    key={p.id}
                    onClick={() => setSelection({ type: "apikey", providerId: p.id })}
                    style={{ display: "flex", alignItems: "center", gap: 7, padding: "5px 8px", borderRadius: 5, cursor: "pointer", background: isSelected ? "var(--bg-selected)" : "none" }}
                    onMouseEnter={(e) => { if (!isSelected) e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { if (!isSelected) e.currentTarget.style.background = "none"; }}
                  >
                    <ProviderIcon id={p.id} size={16} />
                    <span style={{ fontSize: 12, color: "var(--text)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.displayName}</span>
                  </div>
                );
              })}

              {/* Divider before custom providers, only when there are active managed providers */}
              {(activeOAuth.length > 0 || activeApiKey.length > 0) && providers.length > 0 && (
                <div style={{ margin: "4px 8px", borderTop: "1px solid var(--border)" }} />
              )}

              {/* Custom providers */}
              {loading ? (
                <div style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-muted)" }}>Loading…</div>
              ) : providers.map(([pName, pData]) => {
                const isProviderSelected = selection?.type === "provider" && selection.name === pName;
                const models = pData.models ?? [];
                const dot = credentialDot(pName, apiKeyProviders, oauthProviders, apiKeyConfigured[pName] === true);
                return (
                  <div key={pName} style={{ marginBottom: 2 }}>
                    {/* Provider row。列表只来自 models.json，所以不加「自定义」来源标签
                        （每行都是自制 provider，标签没有区分度）；只补凭据点 + 模型数。 */}
                    <div
                      onClick={() => setSelection({ type: "provider", name: pName })}
                      style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 8px", borderRadius: 5, cursor: "pointer", background: isProviderSelected ? "var(--bg-selected)" : "none" }}
                      onMouseEnter={(e) => { if (!isProviderSelected) e.currentTarget.style.background = "var(--bg-hover)"; }}
                      onMouseLeave={(e) => { if (!isProviderSelected) e.currentTarget.style.background = "none"; }}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-dim)", flexShrink: 0 }}>
                        <rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" />
                        <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
                        <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
                        <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
                        <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
                      </svg>
                      <span style={{ fontSize: 12, fontWeight: isProviderSelected ? 600 : 400, color: "var(--text)", fontFamily: "var(--font-mono)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {pName}
                      </span>
                      <span style={{ fontSize: 10, color: "var(--text-dim)", flexShrink: 0 }}>{models.length} models</span>
                      {dot && (
                        <span
                          title={dot === "configured" ? "凭据已配置" : "凭据未配置"}
                          style={{
                            width: 7, height: 7, borderRadius: "50%", flexShrink: 0,
                            background: dot === "configured" ? "#4ade80" : "#ef4444",
                          }}
                        />
                      )}
                    </div>

                    {/* Model rows */}
                    {models.map((m, i) => {
                      const isModelSelected = selection?.type === "model" && selection.providerName === pName && selection.index === i;
                      return (
                        <div
                          key={i}
                          onClick={() => setSelection({ type: "model", providerName: pName, index: i })}
                          style={{ display: "flex", alignItems: "center", gap: 6, padding: "5px 8px 5px 26px", borderRadius: 5, cursor: "pointer", background: isModelSelected ? "var(--bg-selected)" : "none" }}
                          onMouseEnter={(e) => { if (!isModelSelected) e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { if (!isModelSelected) e.currentTarget.style.background = "none"; }}
                        >
                          <span style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: m.id ? "var(--text-muted)" : "var(--text-dim)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {m.id || "new model"}
                          </span>
                          {m.reasoning && (
                            <span style={{ fontSize: 9, padding: "1px 4px", background: "rgba(99,102,241,0.12)", color: "rgba(99,102,241,0.8)", borderRadius: 3, flexShrink: 0 }}>T</span>
                          )}
                        </div>
                      );
                    })}

                    {/* Add model button */}
                    <div
                      onClick={(e) => { e.stopPropagation(); addModel(pName); }}
                      style={{ display: "flex", alignItems: "center", gap: 4, padding: "4px 8px 4px 26px", borderRadius: 5, cursor: "pointer", color: "var(--text-dim)" }}
                      onMouseEnter={(e) => { e.currentTarget.style.color = "var(--accent)"; e.currentTarget.style.background = "var(--bg-hover)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                    >
                      <span style={{ fontSize: 11 }}>+ model</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Add provider */}
            <div style={{ borderTop: "1px solid var(--border)", padding: "8px 6px" }}>
              <button onClick={() => setPickerOpen(true)} style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                width: "100%", padding: "6px 0", background: "none", border: "1px dashed var(--border)", borderRadius: 5,
                color: "var(--text-muted)", cursor: "pointer", fontSize: 12,
              }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.color = "var(--accent)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.color = "var(--text-muted)"; }}
              >
                + Add provider
              </button>
            </div>
          </div>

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
          ) : saveNotice ? (
            <span style={{ fontSize: 12, color: "var(--text-muted)", flex: 1 }}>{saveNotice}</span>
          ) : null}
          <button onClick={handleCancel} style={{ padding: "6px 14px", background: "none", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", cursor: "pointer", fontSize: 13 }}>
            Cancel
          </button>
          <button onClick={handleSave} disabled={saving || savedOk} style={{
            position: "relative",
            padding: "6px 16px",
            minWidth: 92,
            background: savedOk ? "#16a34a" : saving ? "var(--bg-panel)" : "var(--accent)",
            border: "none", borderRadius: 6,
            color: savedOk ? "#fff" : saving ? "var(--text-muted)" : "#fff",
            cursor: (saving || savedOk) ? "default" : "pointer", fontSize: 13, fontWeight: 600,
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
        oauthProviders={oauthProviders}
        apiKeyProviders={apiKeyProviders}
        onSelectOAuth={(id) => setSelection({ type: "oauth", providerId: id })}
        onSelectApiKey={(id) => setSelection({ type: "apikey", providerId: id })}
        onAddCustom={addCustomProvider}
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
    </>
  );
}
