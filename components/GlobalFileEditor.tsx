"use client";

import { useEffect, useState, useCallback } from "react";
import { CodeMirrorEditor } from "./CodeMirrorEditor";
import { useTheme } from "@/hooks/useTheme";

interface Props {
  filePath: string; // "__soul__" or "__harness__"
}

const FILE_CONFIG: Record<string, { apiPath: string; title: string }> = {
  "__soul__":    { apiPath: "/api/soul",    title: "soul.md" },
  "__harness__": { apiPath: "/api/harness", title: "harness.md" },
};

export function GlobalFileEditor({ filePath }: Props) {
  const config = FILE_CONFIG[filePath];
  const { isDark } = useTheme();
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!config) return;
    setLoading(true);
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
      await fetch(config.apiPath, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(String(e));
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
