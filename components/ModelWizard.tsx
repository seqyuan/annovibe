"use client";

/**
 * 「添加模型向导」—— custom provider 的创建漏斗（设计评审 2026-12-06 的落地）。
 *
 * **不是第二条写路径**：三步产出 `ProviderEntry + models[]`，经 `onImport` 注入编辑器
 * config（与 discover 导入同通道），由现有 Save 管线落盘 —— revision 栅栏 / 凭据脱敏 /
 * sanitize 回读全部复用。合并语义（同 id 跳过、baseUrl 认亲、key 只在填写时覆盖）在
 * `lib/model-wizard.ts` 里纯函数化并被单测钉住。
 *
 * 字段层的三条硬规则（评审结论）：
 * - 上下文窗口是**单个数字** + 快捷 chips，不是多选「支持档位」（models.json 无落点）；
 * - 思考档位默认**目录驱动只读**，覆盖走 Advanced 的 ThinkingLevelMapEditor；
 * - 摘要句只描述将要写盘的值（contextWindow/maxTokens 永远显式写，省略时 pi 默认
 *   128000/16384，不是 1M）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModelEntry, ProviderEntry } from "@/components/ModelsConfigTree";
import {
  AdvancedSection,
  Check,
  Field,
  NumInput,
  SecretTextInput,
  SectionTitle,
  Select,
  TextInput,
} from "@/components/ModelsConfigFields";
import { ThinkingLevelMapEditor } from "@/components/ThinkingLevelMapEditor";
import { MODEL_PRESETS, WIZARD_API_OPTIONS, defaultProviderName, isValidProviderName, presetById } from "@/lib/model-presets";
import {
  draftFromCatalog,
  draftToModelEntry,
  mergeWizardModels,
  normalizeModelIdRows,
  resolveWizardTarget,
  resolveWizardApiKey,
  NO_AUTH_PLACEHOLDER_KEY,
  wizardSummaryLine,
  type WizardModelDraft,
  type WizardModelMeta,
} from "@/lib/model-wizard";
import { hasDeepseekCompat, setDeepseekCompat, withGpt5ResponsesDefaults } from "@/lib/models-config-model";
import { fallbackThinkingLevelsFor } from "@/lib/thinking-levels";
import { normalizeBaseUrl } from "@/lib/base-url";
import { createBatchQueue, type BatchItemState, type BatchVerdict } from "@/lib/model-batch-test";

interface ModelWizardProps {
  existingProviders: Record<string, ProviderEntry>;
  initialPresetId?: string;
  onImport: (providerName: string, provider: ProviderEntry, addedCount: number) => void;
  onClose: () => void;
}

type TestState = BatchItemState;

const CONTEXT_CHIPS = [
  { value: 128000, label: "128K" },
  { value: 200000, label: "200K" },
  { value: 262144, label: "256K" },
  { value: 1000000, label: "1M" },
] as const;

const STEP_TITLES = ["添加模型", "配置模型能力", "校验并添加"];

function isHttpBaseUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value.trim());
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** 草稿创建时就烘焙 GPT-5 默认值：步骤 ② 的摘要与最终落盘条目不能分叉。
 *  纯模块产出 Record 形状，过边界转成编辑器的 ModelEntry（字段集由 draftToModelEntry 保证）。 */
function makeDraft(id: string, meta: WizardModelMeta | undefined, presetCompat: Record<string, unknown> | undefined, api: string): WizardModelDraft {
  const base = draftFromCatalog(id, meta, presetCompat);
  const entry = withGpt5ResponsesDefaults(draftToModelEntry(base) as unknown as ModelEntry, api);
  return {
    ...base,
    reasoning: entry.reasoning ?? false,
    thinkingLevelMap: entry.thinkingLevelMap,
    compat: (entry.compat as Record<string, unknown> | undefined) ?? base.compat,
  };
}

export function ModelWizard({ existingProviders, initialPresetId, onImport, onClose }: ModelWizardProps) {
  const initialPreset = presetById(initialPresetId) ?? presetById("openai-compatible")!;
  const [step, setStep] = useState(0);
  const [presetId, setPresetId] = useState(initialPreset.id);
  const [providerName, setProviderName] = useState(() => defaultProviderName(initialPreset.id, Object.keys(existingProviders)));
  const [api, setApi] = useState<string>(initialPreset.api);
  const [baseUrl, setBaseUrl] = useState(initialPreset.baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [noAuth, setNoAuth] = useState(false);
  const [idRows, setIdRows] = useState<string[]>([""]);
  const [pullState, setPullState] = useState<{ phase: "idle" | "loading" | "error"; message?: string }>({ phase: "idle" });
  const [drafts, setDrafts] = useState<WizardModelDraft[]>([]);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [skipValidation, setSkipValidation] = useState(false);

  const preset = presetById(presetId) ?? initialPreset;
  const ids = useMemo(() => normalizeModelIdRows(idRows), [idRows]);
  const targetName = resolveWizardTarget(providerName.trim(), baseUrl, existingProviders);
  const targetExisting = existingProviders[targetName];
  // 免鉴权（P4a）：勾选时用占位 key（pi 要求非空，本地端点忽略它）。
  const effectiveApiKey = resolveWizardApiKey(apiKey, noAuth);

  // 批量测试队列（并发 2 / 可取消 / 重入保留 pass）：纯逻辑在 lib/model-batch-test.ts。
  // run 通过 ref 读最新连接字段与 drafts，避免闭包锁死旧值；队列只创建一次。
  const testContextRef = useRef({ drafts, baseUrl, api, apiKey: effectiveApiKey, targetName });
  testContextRef.current = { drafts, baseUrl, api, apiKey: effectiveApiKey, targetName };
  const queue = useMemo(() => createBatchQueue({
    concurrency: 2,
    onChange: setTests,
    run: async (id, signal): Promise<BatchVerdict> => {
      const ctx = testContextRef.current;
      const draft = ctx.drafts.find((d) => d.id === id);
      if (!draft) return { phase: "fail", message: "Model removed" };
      const providerDraft: ProviderEntry = {
        baseUrl: normalizeBaseUrl(ctx.baseUrl),
        api: ctx.api,
        ...(ctx.apiKey.trim() ? { apiKey: ctx.apiKey.trim() } : {}),
      };
      try {
        const res = await fetch("/api/models-config/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerName: ctx.targetName, provider: providerDraft, model: draftToModelEntry(draft) }),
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
  // 关窗/卸载中止在飞请求：每个测试都是真实计费调用，不能留在后台继续跑。
  useEffect(() => () => queue.abort(), [queue]);
  const closeWizard = useCallback(() => { queue.reset(); onClose(); }, [queue, onClose]);

  const applyPreset = (id: string) => {
    const next = presetById(id);
    if (!next) return;
    setPresetId(id);
    setApi(next.api);
    setBaseUrl(next.baseUrl);
    setProviderName(defaultProviderName(next.id, Object.keys(existingProviders)));
    setPullState({ phase: "idle" });
  };

  const step1Issue = !isValidProviderName(providerName.trim())
    ? "Provider 名只能包含字母、数字、. _ -"
    : !isHttpBaseUrl(baseUrl)
      ? "Base URL 必须是 http(s) 地址"
      : ids.length === 0
        ? "至少填写一个 Model ID"
        : null;

  const pullModels = useCallback(async () => {
    if (!isHttpBaseUrl(baseUrl) || pullState.phase === "loading") return;
    setPullState({ phase: "loading" });
    try {
      const res = await fetch("/api/models-config/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: normalizeBaseUrl(baseUrl), apiKey, provider: providerName.trim(), enrich: false }),
      });
      const d = await res.json() as { ok?: boolean; error?: string; models?: { id: string }[] };
      if (!res.ok || !d.ok || !d.models) {
        setPullState({ phase: "error", message: d.error ?? `HTTP ${res.status}` });
        return;
      }
      const pulled = normalizeModelIdRows(d.models.map((m) => m.id));
      setIdRows(pulled.length > 0 ? pulled : [""]);
      setPullState({ phase: "idle", message: `拉取到 ${pulled.length} 个模型` });
    } catch (e) {
      setPullState({ phase: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [baseUrl, apiKey, providerName, pullState.phase]);

  const enterStep2 = useCallback(async () => {
    if (step1Issue) return;
    setStep(1);
    setCatalogNotice(null);
    setExpandedId(ids[0] ?? null);
    let defaults: Record<string, WizardModelMeta> = {};
    try {
      const res = await fetch(`/api/models-config/catalog-defaults?ids=${encodeURIComponent(ids.join(","))}`);
      const d = await res.json() as { defaults?: Record<string, WizardModelMeta> };
      if (res.ok && d.defaults) defaults = d.defaults;
      else setCatalogNotice("目录默认值读取失败：窗口/输出按 pi 默认显式填写，请核对端点文档。");
    } catch {
      setCatalogNotice("目录默认值读取失败：窗口/输出按 pi 默认显式填写，请核对端点文档。");
    }
    const nextDrafts = ids.map((id) => makeDraft(id, defaults[id], preset.compat, api));
    setDrafts(nextDrafts);
    // 连接字段可能已变：旧测试结果全部作废（队列 reset 同时中止在飞）。
    queue.reset();
    setSkipValidation(false);
  }, [step1Issue, ids, preset.compat, api, queue]);

  const updateDraft = (id: string, patch: Partial<WizardModelDraft>) => {
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  const runTests = useCallback((list: WizardModelDraft[], opts?: { keepPass?: boolean }) => {
    queue.start(list.map((d) => d.id), opts);
  }, [queue]);

  const enterStep3 = useCallback(() => {
    setStep(2);
    // 重入只重测非 pass（复审修正 B）：退回上一步改能力字段再前进，
    // 不该为已通过的模型重新计费。「重新校验」按钮才全量重测。
    runTests(drafts, { keepPass: true });
  }, [drafts, runTests]);

  const mergePreview = useMemo(() => {
    const entries = drafts.map((d) => draftToModelEntry(d));
    return mergeWizardModels(
      (targetExisting?.models ?? []) as unknown as Record<string, unknown>[],
      entries,
    );
  }, [drafts, targetExisting]);

  const allPassed = drafts.length > 0 && drafts.every((d) => tests[d.id]?.phase === "pass");
  const anyTesting = drafts.some((d) => tests[d.id]?.phase === "testing" || tests[d.id]?.phase === "pending");
  const canAdd = mergePreview.added > 0 && (allPassed || skipValidation) && !anyTesting;

  const handleAdd = () => {
    if (!canAdd) return;
    const provider: ProviderEntry = {
      ...(targetExisting ?? {}),
      baseUrl: normalizeBaseUrl(baseUrl),
      api,
      ...(effectiveApiKey ? { apiKey: effectiveApiKey } : {}),
      models: mergePreview.models as unknown as ModelEntry[],
    };
    onImport(targetName, provider, mergePreview.added);
    closeWizard();
  };

  const btn = (primary: boolean, disabled: boolean): React.CSSProperties => ({
    padding: "6px 16px",
    background: primary ? (disabled ? "var(--bg-panel)" : "var(--accent)") : "none",
    border: primary ? "none" : "1px solid var(--border)",
    borderRadius: 6,
    color: primary ? (disabled ? "var(--text-muted)" : "#fff") : "var(--text-muted)",
    cursor: disabled ? "default" : "pointer",
    fontSize: 13,
    fontWeight: primary ? 600 : 400,
  });

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 1100, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) closeWizard(); }}
    >
      <div style={{ width: 760, maxWidth: "calc(100vw - 32px)", maxHeight: "min(82vh, calc(100vh - 32px))", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, display: "flex", flexDirection: "column", boxShadow: "0 8px 32px rgba(0,0,0,0.22)", overflow: "hidden" }}>
        {/* Header：标题 + 步骤指示 */}
        <div style={{ padding: "12px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text)" }}>{STEP_TITLES[step]}</span>
            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
              {STEP_TITLES.map((title, i) => (
                <span key={title} style={{ color: i === step ? "var(--accent)" : undefined, fontWeight: i === step ? 600 : 400 }}>
                  {i > 0 && " · "}{i + 1} {title}
                </span>
              ))}
            </span>
          </div>
          <button onClick={closeWizard} style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "2px 6px" }}>×</button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: "auto", padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
          {step === 0 && (
            <>
              <Field label="端点预设">
                <Select value={presetId} onChange={applyPreset} options={MODEL_PRESETS.map((p) => p.id)} required />
                <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>{preset.label} — {preset.description}</span>
              </Field>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Field label="Provider 名 *">
                  <TextInput value={providerName} onChange={setProviderName} placeholder="my-relay" mono />
                </Field>
                <Field label="API 类型 *">
                  <Select value={api} onChange={setApi} options={WIZARD_API_OPTIONS} required />
                </Field>
              </div>
              <Field label="Base URL *">
                <TextInput value={baseUrl} onChange={setBaseUrl} placeholder="https://api.example.com/v1" mono />
              </Field>
              <Field label="API Key">
                <SecretTextInput value={noAuth ? "" : apiKey} onChange={setApiKey} placeholder="_literal key / ENV_VAR / !command_" mono disabled={noAuth} />
                <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
                  {noAuth
                    ? `将写入占位 key「${NO_AUTH_PLACEHOLDER_KEY}」；本地端点（ollama / vllm）会忽略它。pi 要求非空 key，无真正的免鉴权模式。`
                    : "留空 = 沿用目标 provider 已保存的 key（若存在）。key 不会回显。"}
                </span>
                <Check label="无需鉴权（本地端点，如 ollama / vllm）" checked={noAuth} onChange={setNoAuth} />
              </Field>
              <div>
                <SectionTitle>Model IDs</SectionTitle>
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                  {idRows.map((row, i) => (
                    <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <div style={{ flex: 1 }}>
                        <TextInput value={row} onChange={(v) => setIdRows((prev) => prev.map((r, j) => (j === i ? v : r)))} placeholder={preset.modelIdPlaceholder} mono />
                      </div>
                      <button
                        onClick={() => setIdRows((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : [""]))}
                        style={{ flexShrink: 0, padding: "4px 8px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: "#ef4444", cursor: "pointer", fontSize: 11 }}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <button onClick={() => setIdRows((prev) => [...prev, ""])}
                    style={{ padding: "4px 10px", background: "none", border: "1px dashed var(--border)", borderRadius: 4, color: "var(--text-muted)", cursor: "pointer", fontSize: 11 }}>
                    + 添加一行
                  </button>
                  <button onClick={pullModels} disabled={!isHttpBaseUrl(baseUrl) || pullState.phase === "loading"}
                    style={{ padding: "4px 10px", background: "none", border: "1px solid var(--border)", borderRadius: 4, color: (!isHttpBaseUrl(baseUrl) || pullState.phase === "loading") ? "var(--text-dim)" : "var(--text-muted)", cursor: (!isHttpBaseUrl(baseUrl) || pullState.phase === "loading") ? "default" : "pointer", fontSize: 11 }}>
                    {pullState.phase === "loading" ? "拉取中…" : "从端点拉取模型列表"}
                  </button>
                  {pullState.message && (
                    <span style={{ fontSize: 10, color: pullState.phase === "error" ? "#ef4444" : "var(--text-dim)" }}>{pullState.message}</span>
                  )}
                </div>
                <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 6, display: "block" }}>
                  拉取仅适用于 OpenAI 兼容 / Ollama 端点；Anthropic / Google 格式请手动填写。
                </span>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              {catalogNotice && (
                <div role="status" style={{ padding: "6px 12px", fontSize: 12, background: "rgba(234,179,8,0.08)", border: "1px solid rgba(234,179,8,0.3)", borderRadius: 6, color: "rgba(234,179,8,0.95)" }}>
                  {catalogNotice}
                </div>
              )}
              <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
                目标 provider：<code style={{ fontFamily: "var(--font-mono)" }}>{targetName}</code>
                {targetExisting ? "（已存在：新模型追加，同 id 跳过）" : "（新建）"}
              </span>
              {drafts.map((draft) => {
                const open = expandedId === draft.id;
                const levels = fallbackThinkingLevelsFor({ reasoning: draft.reasoning, thinkingLevelMap: draft.thinkingLevelMap });
                return (
                  <div key={draft.id} style={{ border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)", overflow: "hidden" }}>
                    <div
                      onClick={() => setExpandedId(open ? null : draft.id)}
                      style={{ padding: "10px 14px", cursor: "pointer", display: "flex", alignItems: "center", gap: 10 }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 600, fontFamily: "var(--font-mono)", color: "var(--text)" }}>{draft.id}</span>
                      <span style={{ flex: 1, fontSize: 10, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {wizardSummaryLine(draft)}
                      </span>
                      <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{open ? "▾" : "▸"}</span>
                    </div>
                    {open && (
                      <div style={{ padding: "0 14px 14px", display: "flex", flexDirection: "column", gap: 12 }}>
                        {!draft.fromCatalog && (
                          <span style={{ fontSize: 10, color: "rgba(234,179,8,0.95)" }}>
                            目录未收录该 id：窗口/输出为 pi 默认值（128K / 16K），请按端点文档核对。
                          </span>
                        )}
                        <Field label="显示名称">
                          <TextInput value={draft.name} onChange={(v) => updateDraft(draft.id, { name: v })} placeholder={draft.id} />
                        </Field>
                        <Field label="上下文窗口（tokens）">
                          <NumInput value={draft.contextWindow} min={1} onChange={(v) => updateDraft(draft.id, { contextWindow: v ?? 128000 })} placeholder="128000" />
                          <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                            {CONTEXT_CHIPS.map((chip) => (
                              <button key={chip.value} onClick={() => updateDraft(draft.id, { contextWindow: chip.value })}
                                style={{
                                  padding: "2px 10px", fontSize: 10, borderRadius: 4, cursor: "pointer",
                                  border: `1px solid ${draft.contextWindow === chip.value ? "var(--accent)" : "var(--border)"}`,
                                  background: draft.contextWindow === chip.value ? "var(--accent)" : "none",
                                  color: draft.contextWindow === chip.value ? "#fff" : "var(--text-muted)",
                                }}>
                                {chip.label}
                              </button>
                            ))}
                          </div>
                        </Field>
                        <Field label="最大输出（tokens）">
                          <NumInput value={draft.maxTokens} min={1} onChange={(v) => updateDraft(draft.id, { maxTokens: v ?? 16384 })} placeholder="16384" />
                        </Field>
                        <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
                          <Check label="视觉（image 输入）" checked={draft.image} onChange={(v) => updateDraft(draft.id, { image: v })} />
                          <Check label="思考模式" checked={draft.reasoning} onChange={(v) => updateDraft(draft.id, { reasoning: v })} />
                        </div>
                        {draft.reasoning && (
                          <>
                            <span style={{ fontSize: 10, color: "var(--text-dim)" }}>
                              该模型支持档位：{levels.join(" / ")}（{draft.fromCatalog ? "来自目录" : "pi 默认，可用高级映射修正"}）
                            </span>
                            <AdvancedSection label="高级：思考档位映射 / DeepSeek 兼容" summary={draft.thinkingLevelMap ? `${Object.keys(draft.thinkingLevelMap).length} 项映射` : "默认"} defaultOpen={false}>
                              <ThinkingLevelMapEditor
                                value={draft.thinkingLevelMap}
                                onChange={(v) => updateDraft(draft.id, { thinkingLevelMap: v })}
                              />
                              <Check
                                label="DeepSeek thinking compat（中转端点）"
                                checked={hasDeepseekCompat({ id: draft.id, compat: draft.compat })}
                                onChange={(v) => updateDraft(draft.id, { compat: setDeepseekCompat({ id: draft.id, compat: draft.compat }, v).compat })}
                              />
                            </AdvancedSection>
                          </>
                        )}
                        <button
                          onClick={() => {
                            setDrafts((prev) => prev.filter((d) => d.id !== draft.id));
                            queue.remove(draft.id);
                            setExpandedId(null);
                          }}
                          disabled={drafts.length <= 1}
                          style={{ alignSelf: "flex-start", padding: "3px 10px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: drafts.length <= 1 ? "var(--text-dim)" : "#ef4444", cursor: drafts.length <= 1 ? "default" : "pointer", fontSize: 11 }}
                        >
                          移除该模型
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}

          {step === 2 && (
            <>
              <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
                逐模型调用连接测试（真实请求）。失败不阻断：可跳过校验直接添加，稍后在编辑器里用 Test 复查。
              </span>
              {drafts.map((draft) => {
                const t = tests[draft.id] ?? { phase: "pending" as const };
                const color = t.phase === "pass" ? "#16a34a" : t.phase === "fail" ? "#ef4444" : "var(--text-dim)";
                const detail = t.phase === "testing" ? "测试中…"
                  : t.phase === "pending" ? "排队中"
                    : t.phase === "aborted" ? "已取消"
                      : t.phase === "pass" ? ["通过", t.latencyMs !== undefined ? `${t.latencyMs}ms` : null, t.status !== undefined ? `HTTP ${t.status}` : null].filter(Boolean).join(" · ")
                        : ["失败", t.latencyMs !== undefined ? `${t.latencyMs}ms` : null, t.status !== undefined ? `HTTP ${t.status}` : null, t.message].filter(Boolean).join(" · ");
                const title = t.phase === "fail" && t.actionHint ? `${detail} — ${t.actionHint}` : detail;
                return (
                  <div key={draft.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)" }}>
                    <span style={{ fontSize: 12, fontFamily: "var(--font-mono)", color: "var(--text)", flexShrink: 0 }}>{draft.id}</span>
                    <span style={{ flex: 1, fontSize: 11, color, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={title}>{detail}</span>
                    <span style={{ fontSize: 10, color: "var(--text-dim)", flexShrink: 0 }}>{wizardSummaryLine(draft)}</span>
                    <button
                      onClick={() => {
                        setDrafts((prev) => prev.filter((d) => d.id !== draft.id));
                        queue.remove(draft.id);
                      }}
                      disabled={drafts.length <= 1}
                      title="从本次导入移除该模型"
                      style={{ flexShrink: 0, padding: "2px 8px", background: "none", border: "1px solid rgba(239,68,68,0.3)", borderRadius: 4, color: drafts.length <= 1 ? "var(--text-dim)" : "#ef4444", cursor: drafts.length <= 1 ? "default" : "pointer", fontSize: 11 }}
                    >
                      移除
                    </button>
                  </div>
                );
              })}
              {mergePreview.added === 0 && (
                <span style={{ fontSize: 11, color: "#ef4444" }}>所有 id 已存在于目标 provider「{targetName}」，没有可新增的模型。</span>
              )}
              {mergePreview.skippedIds.length > 0 && mergePreview.added > 0 && (
                <span style={{ fontSize: 10, color: "var(--text-dim)" }}>同 id 跳过：{mergePreview.skippedIds.join("、")}</span>
              )}
              <Check label="跳过校验直接添加（端点暂不可达 / 稍后再测）" checked={skipValidation} onChange={setSkipValidation} />
            </>
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: "10px 18px", borderTop: "1px solid var(--border)", flexShrink: 0, display: "flex", alignItems: "center", gap: 10 }}>
          {step === 0 && step1Issue && <span style={{ flex: 1, fontSize: 11, color: "#ef4444" }}>{step1Issue}</span>}
          {step > 0 && <span style={{ flex: 1 }} />}
          {step > 0 && (
            <button onClick={() => { queue.abort(); setStep(step - 1); }} style={btn(false, false)}>返回</button>
          )}
          {step === 0 && (
            <button onClick={() => void enterStep2()} disabled={Boolean(step1Issue)} style={btn(true, Boolean(step1Issue))}>下一步</button>
          )}
          {step === 1 && (
            <button onClick={enterStep3} disabled={drafts.length === 0} style={btn(true, drafts.length === 0)}>校验并添加</button>
          )}
          {step === 2 && (
            <>
              <button onClick={() => runTests(drafts)} disabled={anyTesting} style={btn(false, anyTesting)}>重新校验</button>
              <button onClick={handleAdd} disabled={!canAdd} style={btn(true, !canAdd)}>
                添加到编辑器{mergePreview.added > 0 ? `（${mergePreview.added} 个模型）` : ""}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}