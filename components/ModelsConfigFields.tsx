/**
 * `ModelsConfig` 的表单基础件（从 `ModelsConfig.tsx` 原样搬出，**行为零变化**）。
 *
 * 为什么单独成文件：这些是叶子组件 —— `ProviderDetail` / `ModelDetail` / `OAuthDetail` /
 * `ApiKeyDetail` / `DiscoverModelsDialog` 全都依赖它们。先把叶子搬走，下一块（`ModelsConfigForm`）
 * 才不会和 `ModelsConfig` 形成循环依赖。props 逐字未改。
 *
 * `API_OPTIONS` 仍然留在 `ModelsConfig.tsx`（只被表单侧使用，随下一块搬）；
 * `inputStyle` 必须导出：`ModelOverridesSection` 还在原文件里复用它。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { parseNumericField } from "@/lib/models-config-model";
import { isSecretConfigured } from "@/lib/models-config-secrets";

// ── Form field helpers ────────────────────────────────────────────────────────

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 500 }}>{label}</label>
      {children}
    </div>
  );
}

export const inputStyle = {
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

export function TextInput({ value, onChange, placeholder, mono }: { value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean }) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
    style={{ ...inputStyle, fontFamily: mono ? "var(--font-mono)" : "inherit" }} />;
}

export function SecretTextInput({
  value,
  onChange,
  placeholder,
  mono,
  onKeyDown,
  autoComplete = "off",
  spellCheck = false,
  disabled = false,
  style,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  autoComplete?: string;
  spellCheck?: boolean;
  disabled?: boolean;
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
        disabled={disabled}
        style={{ ...inputStyle, paddingRight: 34, fontFamily: mono ? "var(--font-mono)" : "inherit", ...(disabled ? { opacity: 0.55, cursor: "not-allowed" } : {}) }}
        autoComplete={autoComplete}
        spellCheck={spellCheck}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide API key" : "Show API key"}
        title={visible ? "Hide API key" : "Show API key"}
        disabled={disabled}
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

/**
 * 数字输入框。受控值是数字（`undefined` = 未设 / 继承），取值全部交给 `parseNumericField()`：
 * 空串、非法文本、整数化、下限 clamp 都在那一处，6 个调用点不再各自 `parseInt`。
 *
 * `min` / `integer` 同时落到 DOM 属性（`min` / `step`）与取值逻辑：浏览器只负责不显示上调箭头，
 * 真正拦住 `0`（`contextWindow` 会被 pi 整份拒绝）的是取值前的 clamp。
 */
export function NumInput({
  value,
  onChange,
  placeholder,
  min = 0,
  integer = true,
}: {
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  placeholder?: string;
  min?: number;
  integer?: boolean;
}) {
  return (
    <input
      type="number"
      value={value === undefined ? "" : String(value)}
      onChange={(e) => onChange(parseNumericField(e.target.value, { min, integer }))}
      placeholder={placeholder}
      min={min}
      step={integer ? 1 : "any"}
      style={inputStyle}
    />
  );
}

export function Select({ value, onChange, options, required }: { value: string; onChange: (v: string) => void; options: readonly string[]; required?: boolean }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      style={{ ...inputStyle, color: value ? "var(--text)" : "var(--text-dim)" }}>
      {!required && <option value="">— inherit / none —</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: "var(--text-muted)" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}
        style={{ width: 13, height: 13, accentColor: "var(--accent)", cursor: "pointer" }} />
      {label}
    </label>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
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
 *
 * `label` 用 `ReactNode` 只是为了允许在标题里包一个 `textTransform: "none"` 的片段
 * （标题本身是大写样式，中文 + camelCase 混排时全大写很难认）。现有调用方传字符串，渲染不变。
 */
export function AdvancedSection({ label, summary, defaultOpen = false, children }: {
  label: React.ReactNode;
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
export function HeaderRowsEditor({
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

/**
 * 把用户配置里的名字压成一行再塞进 `window.confirm`（纯文本，但换行能构造多段式文案），
 * 同时限制长度，避免超长 id 把对话框撑爆。
 */
export function flattenConfirmLabel(value: unknown): string {
  return String(value ?? "").replace(/[\r\n]+/g, " ").slice(0, 60);
}

/**
 * 键序无关的 JSON 序列化，专用于 dirty 判断 / 保存基线。
 *
 * 保存后会从磁盘回读基线，而服务端 sanitize 会重建对象（过滤空 id、给 cost 补键），
 * 键序可能与编辑器里的不一致；直接 `JSON.stringify` 比较会把这当成「有未保存改动」。
 */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort().filter((key) => obj[key] !== undefined);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(obj[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
