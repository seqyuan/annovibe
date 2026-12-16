"use client";

/**
 * 模型可见性对话框（P4b，tech-debt §65）。
 *
 * 数据来自 `GET/PUT /api/models/visibility`；开关一拨即存（`settings.json` 的
 * `enabledModels`，不是 models.json 的 Save 管线），保存后通过 `onChanged` 让
 * composer 重新拉 `/api/models`（服务端已 invalidate 60s 缓存）。
 *
 * 两条如实告知（见 `lib/model-visibility.ts` 的模块注释）：
 * - `enabledModels` 没有排除语法，每次切换会把当前可见集合**物化为显式 `provider/id` 列表**
 *   （保留 `:level` pin） → 之后新增的模型默认不可见，需要回来再开；
 * - 至少保留一个可见模型（服务端 422 兜底，这里提前禁用最后一个的勾选）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isExplicitPatternList } from "@/lib/model-visibility";

interface VisibilityModel {
  key: string;
  provider: string;
  id: string;
  name: string;
  visible: boolean;
}

interface VisibilityInfo {
  patterns: string[] | null;
  pins: Record<string, string>;
  models: VisibilityModel[];
  warnings: string[];
}

export function ModelVisibilityDialog({ cwd, onClose, onChanged }: {
  cwd: string | null;
  onClose: () => void;
  /** 有任一开关保存成功时触发（让 composer 重拉 /api/models）。 */
  onChanged?: () => void;
}) {
  const [info, setInfo] = useState<VisibilityInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/models/visibility${query}`, { cache: "no-store" });
      const d = await res.json() as { visibility?: VisibilityInfo; error?: string };
      if (!res.ok || !d.visibility) {
        setLoadError(d.error ?? `HTTP ${res.status}`);
        return;
      }
      if (!mountedRef.current) return;
      setInfo(d.visibility);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => { mountedRef.current = false; };
  }, [load]);

  const toggle = useCallback(async (model: VisibilityModel) => {
    if (busyKey) return;
    setBusyKey(model.key);
    setSaveError(null);
    try {
      const res = await fetch("/api/models/visibility", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: cwd ?? undefined, key: model.key, visible: !model.visible }),
      });
      const d = await res.json() as { visibility?: VisibilityInfo; error?: string; code?: string };
      if (!res.ok || !d.visibility) {
        // 服务端 422（至少保留一个可见模型）/ 400（未知模型）/ 500（写盘失败）。
        setSaveError(d.error ?? `HTTP ${res.status}`);
        return;
      }
      if (!mountedRef.current) return;
      setInfo(d.visibility);
      onChanged?.();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }, [busyKey, cwd, onChanged]);

  const visibleCount = useMemo(
    () => (info ? info.models.filter((m) => m.visible).length : 0),
    [info],
  );
  const grouped = useMemo(() => {
    const groups: Array<{ provider: string; models: VisibilityModel[] }> = [];
    for (const model of info?.models ?? []) {
      let group = groups.find((g) => g.provider === model.provider);
      if (!group) {
        group = { provider: model.provider, models: [] };
        groups.push(group);
      }
      group.models.push(model);
    }
    return groups;
  }, [info]);

  const patternsText = info?.patterns && info.patterns.length > 0 ? info.patterns.join(" , ") : null;

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 1200, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="model-visibility-dialog"
        style={{ width: 640, maxWidth: "calc(100vw - 32px)", maxHeight: "min(80vh, calc(100vh - 32px))", background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 10, display: "flex", flexDirection: "column", boxShadow: "0 8px 32px rgba(0,0,0,0.22)", overflow: "hidden" }}
      >
        <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>模型可见性</div>
            <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 2 }}>
              控制哪些模型出现在模型选择器中（写入 settings.json 的 enabledModels）。开关即存。
            </div>
          </div>
          <button onClick={onClose} aria-label="关闭模型可见性" style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: "2px 6px" }}>×</button>
        </div>

        <div style={{ padding: "8px 16px", borderBottom: "1px solid var(--border)", flexShrink: 0, fontSize: 11, color: "var(--text-dim)", lineHeight: "17px" }}>
          {patternsText
            ? (
              <>
                当前 enabledModels 规则：<code style={{ fontFamily: "var(--font-mono)", color: "var(--text-muted)" }}>{patternsText}</code>
                {!isExplicitPatternList(info?.patterns) && (
                  <span>（含通配 / 模糊规则；首次切换会展开为显式列表）</span>
                )}
              </>
            )
            : "当前未设置 enabledModels（全部模型可见）；首次切换会把可见集合写成显式列表。"}
          <div>每次切换都会写入显式 provider/id 列表（保留思考档位 pin）；之后新增的模型默认不显示，需在此打开。</div>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "6px 0" }}>
          {loading && (
            <div style={{ padding: 20, fontSize: 12, color: "var(--text-muted)" }}>正在读取模型可见性…</div>
          )}
          {!loading && loadError && (
            <div role="alert" style={{ padding: 16, fontSize: 12, color: "#f87171" }}>
              读取失败：{loadError}
              <button onClick={() => void load()} style={{ marginLeft: 10, padding: "2px 8px", fontSize: 11, background: "none", border: "1px solid var(--border)", borderRadius: 4, color: "var(--text-muted)", cursor: "pointer" }}>重试</button>
            </div>
          )}
          {!loading && !loadError && grouped.length === 0 && (
            <div style={{ padding: 20, fontSize: 12, color: "var(--text-dim)" }}>没有可用模型。</div>
          )}
          {!loading && !loadError && grouped.map((group) => (
            <div key={group.provider}>
              <div style={{ padding: "6px 16px 2px", fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.06em" }}>{group.provider}</div>
              {group.models.map((model) => {
                const lastVisible = model.visible && visibleCount <= 1;
                const disabled = busyKey !== null || lastVisible;
                const pin = info?.pins[`${model.provider}:${model.id}`];
                return (
                  <label
                    key={model.key}
                    title={lastVisible ? "至少保留一个可见模型" : model.key}
                    style={{
                      display: "flex", alignItems: "center", gap: 8, padding: "6px 16px 6px 22px",
                      cursor: disabled ? "default" : "pointer", opacity: disabled && busyKey === null && lastVisible ? 0.6 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={model.visible}
                      disabled={disabled}
                      onChange={() => void toggle(model)}
                      style={{ width: 14, height: 14, accentColor: "var(--accent)" }}
                    />
                    <span style={{ fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model.name}</span>
                    <span style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{model.id}</span>
                    {pin && <span style={{ fontSize: 10, color: "var(--accent)" }}>pin {pin}</span>}
                    {busyKey === model.key && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>保存中…</span>}
                  </label>
                );
              })}
            </div>
          ))}
          {!loading && !loadError && info && info.warnings.length > 0 && (
            <div style={{ padding: "8px 16px", fontSize: 11, color: "rgba(234,179,8,0.95)", lineHeight: "17px" }}>
              enabledModels 告警：{info.warnings.join("; ")}
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "10px 16px", borderTop: "1px solid var(--border)", flexShrink: 0 }}>
          <span style={{ fontSize: 11, color: "#f87171", flex: 1 }}>{saveError}</span>
          <button onClick={onClose} style={{ padding: "6px 14px", background: "none", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
