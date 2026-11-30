"use client";

import { useEffect, useState, useCallback } from "react";
import { CodeMirrorEditor } from "./CodeMirrorEditor";
import { useTheme } from "@/hooks/useTheme";

interface Props {
  filePath: string; // "__soul__" or "__harness__"
}

const FILE_CONFIG: Record<string, { apiPath: string; title: string }> = {
  "__soul__":    { apiPath: "/api/soul",    title: "SOUL.md" },
  "__harness__": { apiPath: "/api/harness", title: "HARNESS.md" },
};

export function GlobalFileEditor({ filePath }: Props) {
  const config = FILE_CONFIG[filePath];
  const { isDark } = useTheme();
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  /**
   * 保存失败单独一格，**不复用 `error`**：`error` 会把整个编辑器换成错误页（下面那个 early return），
   * 那时用户刚写的正文就一起没了。保存失败只该在工具栏上说一句。
   */
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!config) return;
    setLoading(true);
    // 切换文件（SOUL.md ↔ HARNESS.md）时上一份的三个状态都清零，否则旧文件的成功/失败提示会挂在新文件上。
    setSaved(false);
    setSaveError(null);
    setError(null);
    fetch(config.apiPath)
      .then((r) => r.json())
      .then((d: { content?: string }) => setContent(d.content ?? ""))
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [config]);

  const handleSave = useCallback(async () => {
    if (!config) return;
    setSaving(true);
    try {
      const res = await fetch(config.apiPath, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) {
        // `apiErrorResponse` / 409 的文案（例如 DANGLING_LINK_MESSAGE）只存在响应体里。
        // 以前这里不看 `res.ok`，于是失败会显示成“已保存” —— 一个会撒谎的保存按钮。
        const body = await res.json().catch(() => ({} as { error?: string }));
        setSaveError(body.error ?? `Save failed (${res.status})`);
        return;
      }
      setSaveError(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      // 网络层失败同样只进工具栏：`error` 会把编辑器整页换掉，连带丢掉未保存的正文。
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [config, content]);

  if (!config) return null;
  if (loading) {
    return <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>Loading…</div>;
  }
  if (error) {
    return <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#f87171", fontSize: 13 }}>{error}</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Toolbar */}
      <div style={{
        display: "flex", alignItems: "center", gap: 12,
        padding: "4px 16px", borderBottom: "1px solid var(--border)",
        fontSize: 11, color: "var(--text-dim)", background: "var(--bg)", flexShrink: 0,
      }}>
        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600, color: "var(--text)" }}>{config.title}</span>
        <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--text-dim)" }}>Global</span>
        {saveError && (
          <span
            style={{ color: "#f87171", maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            title={saveError}
          >
            {saveError}
          </span>
        )}
        {saved && (
          <span style={{ color: "#4ade80", fontWeight: 600, animation: "saved-pop 0.3s ease" }}>✓ Saved</span>
        )}
        <button
          onClick={handleSave}
          disabled={saving}
          title="Save (Ctrl+S)"
          style={{
            padding: "2px 10px", fontSize: 11, cursor: saving ? "not-allowed" : "pointer",
            background: "var(--accent)", color: "#fff", border: "1px solid var(--accent)",
            borderRadius: 5, fontWeight: 600, opacity: saving ? 0.6 : 1,
          }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <div style={{ flex: 1, overflow: "hidden" }}>
        <CodeMirrorEditor
          initialContent={content}
          language="markdown"
          isDark={isDark}
          onChange={setContent}
          onSave={handleSave}
        />
      </div>
    </div>
  );
}
