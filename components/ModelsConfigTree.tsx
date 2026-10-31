"use client";

import { ProviderIcon } from "@/components/ProviderIcons";

// ── Types shared with ModelsConfig ───────────────────────────────────────────
//
// 这几个类型原本定义在 `ModelsConfig.tsx` 里。左栏树搬出来后两边都要用，而树是更底层
// 的模块（`ModelsConfig` → `ModelsConfigTree` → `ProviderIcon`），所以定义留在这里、
// `ModelsConfig.tsx` 反过来 import —— 只有一份定义，也不形成循环依赖。

/** models.json 里的一条模型定义（`providers.<name>.models[]`）。 */
export interface ModelEntry {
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

/**
 * `providers.<name>.modelOverrides[<modelId>]`：对模型定义做**深合并覆盖**。
 *
 * 与 `models[]` 的区别：`models[]` 是整体替换一条模型定义，`modelOverrides` 只覆盖列出的字段，
 * 其余字段仍来自 `models[]` 或内置目录（覆盖**后**应用）。所以这里只列编辑器会写的字段，
 * 手写在 models.json 里的其它字段（`cost` / `compat` …）用索引签名保留 —— 编辑器不解释、也不能吞掉它们。
 */
export interface ModelOverrideEntry {
  api?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  contextWindow?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  /** 未在编辑器里建模的字段（`cost` / `compat` …）：原样透传。 */
  [key: string]: unknown;
}

/** models.json 里的一个 provider（`providers.<name>`）。 */
export interface ProviderEntry {
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  models?: ModelEntry[];
  /** 模型覆盖簿：`modelId → 覆盖条目`（不是数组，也不是 `models[]` 的替代品）。 */
  modelOverrides?: Record<string, ModelOverrideEntry>;
}

/** 当前选中项：受管 OAuth / 受管 API-key / models.json 里的 provider 或其中一条模型。 */
export type Selection =
  | { type: "provider"; name: string }
  | { type: "model"; providerName: string; index: number }
  | { type: "oauth"; providerId: string }
  | { type: "apikey"; providerId: string };

/** provider 行凭据点的三种结果：已配置 / 明确未配置 / 无从判断（不画点）。 */
export type CredentialDot = "configured" | "missing" | null;

/** 树只渲染 OAuth 行的图标与名字（完整类型留在 `ModelsConfig`）。 */
export interface TreeOAuthProvider {
  id: string;
  name: string;
}

/** 树只渲染 API-key 行的图标与显示名。 */
export interface TreeApiKeyProvider {
  id: string;
  displayName: string;
}

// ── Props ─────────────────────────────────────────────────────────────────────

/**
 * 左栏导航树的 props。
 *
 * 显式列全：**不要**把整个 `config` 传进来（那会让树再长出一批隐式依赖），也**不要**
 * 在这里放任何状态 —— 选中项、展开态、凭据点都由 `ModelsConfig` 算好传下来，树只负责画。
 */
export interface ModelsConfigTreeProps {
  /** 已登录的 OAuth 订阅（父组件 `oauthProviders.filter(p => p.loggedIn)`）。 */
  activeOAuth: TreeOAuthProvider[];
  /** 已配置 key 的受管 provider（父组件 `apiKeyProviders.filter(p => p.configured)`）。 */
  activeApiKey: TreeApiKeyProvider[];
  /** `Object.entries(config.providers ?? {})`，只读。 */
  providers: [string, ProviderEntry][];
  /** 当前选中项（决定行的高亮）。 */
  selection: Selection | null;
  /** 父组件仍在加载 provider 列表时，自定义 provider 区显示 `Loading…`。 */
  loading: boolean;
  /**
   * provider 名 → 凭据点状态。判断要看三份数据（models.json 的 apiKey、
   * `/api/auth/all-providers`、`/api/auth/providers`），都在父组件手里，树只消费结果。
   */
  credentialDots: Map<string, CredentialDot>;
  onSelectOAuth: (providerId: string) => void;
  onSelectApiKey: (providerId: string) => void;
  onSelectProvider: (name: string) => void;
  onSelectModel: (providerName: string, index: number) => void;
  onAddModel: (providerName: string) => void;
  onAddProvider: () => void;
}

// ── Tree ──────────────────────────────────────────────────────────────────────

/** 左栏导航树：OAuth 订阅 / API-key provider / 自定义 provider 与其模型行 / 新增入口。 */
export function ModelsConfigTree({
  activeOAuth,
  activeApiKey,
  providers,
  selection,
  loading,
  credentialDots,
  onSelectOAuth,
  onSelectApiKey,
  onSelectProvider,
  onSelectModel,
  onAddModel,
  onAddProvider,
}: ModelsConfigTreeProps) {
  return (
    <div className="models-config-tree" style={{ width: 210, borderRight: "1px solid var(--border)", display: "flex", flexDirection: "column", flexShrink: 0, background: "var(--bg-panel)" }}>
      <div style={{ flex: 1, overflowY: "auto", padding: "8px 6px" }}>
        {/* Active OAuth subscriptions */}
        {activeOAuth.map((p) => {
          const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
          return (
            <div
              key={p.id}
              onClick={() => onSelectOAuth(p.id)}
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
              onClick={() => onSelectApiKey(p.id)}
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
          const dot = credentialDots.get(pName) ?? null;
          return (
            <div key={pName} style={{ marginBottom: 2 }}>
              {/* Provider row。列表只来自 models.json，所以不加「自定义」来源标签
                  （每行都是自制 provider，标签没有区分度）；只补凭据点 + 模型数。 */}
              <div
                onClick={() => onSelectProvider(pName)}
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
                    onClick={() => onSelectModel(pName, i)}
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
                onClick={(e) => { e.stopPropagation(); onAddModel(pName); }}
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
        <button onClick={() => onAddProvider()} style={{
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
  );
}
