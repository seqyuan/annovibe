"use client";

import { useCallback, useEffect, useState } from "react";
import type { ProjectImConfig } from "@/lib/im/config";

interface Props {
  cwd: string;
  onClose?: () => void;
}

interface ImConfigResponse extends Omit<ProjectImConfig, "botSecret"> {
  hasSecret: boolean;
  sessionId: string | null;
}

function Field({ label, value, onChange, placeholder, type = "text", multiline = false }: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  type?: string;
  multiline?: boolean;
}) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 4, fontWeight: 500 }}>{label}</div>
      {multiline ? (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={4}
          style={{
            width: "100%",
            padding: "6px 10px",
            border: "1px solid var(--border)",
            borderRadius: 6,
            background: "var(--bg)",
            color: "var(--text)",
            fontSize: 12,
            fontFamily: "var(--font-mono)",
            resize: "vertical",
            outline: "none",
          }}
        />
      ) : (
        <input
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          style={{
            width: "100%",
            padding: "6px 10px",
            border: "1px solid var(--border)",
            borderRadius: 6,
            background: "var(--bg)",
            color: "var(--text)",
            fontSize: 12,
            fontFamily: "var(--font-mono)",
            outline: "none",
          }}
        />
      )}
    </div>
  );
}

export function ProjectImPanel({ cwd, onClose }: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [botId, setBotId] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [hasExistingSecret, setHasExistingSecret] = useState(false);
  const [requireMention, setRequireMention] = useState(false);
  const [allowedUsersRaw, setAllowedUsersRaw] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/im/project?cwd=${encodeURIComponent(cwd)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as ImConfigResponse;
      setEnabled(data.enabled);
      setBotId(data.botId || "");
      setHasExistingSecret(data.hasSecret);
      setRequireMention(data.requireMentionInGroup);
      setAllowedUsersRaw((data.allowedUsers || []).join("\n"));
      setPairingCode(data.pairingCode || "");
      setSessionId(data.sessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => { void loadConfig(); }, [loadConfig]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const allowedUsers = allowedUsersRaw
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await fetch("/api/im/project", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          config: {
            enabled,
            botId: botId.trim(),
            botSecret: botSecret.trim() || undefined,
            requireMentionInGroup: requireMention,
            allowedUsers,
          },
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as ImConfigResponse;
      setPairingCode(data.pairingCode || "");
      setSessionId(data.sessionId);
      setSuccess("已保存。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [cwd, enabled, botId, botSecret, requireMention, allowedUsersRaw]);

  const handleResetSession = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/im/project", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, config: { enabled } }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as ImConfigResponse;
      setSessionId(data.sessionId);
      setSuccess("Session 已重置。下一条 IM 消息将启动新会话。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [cwd, enabled]);

  if (loading) {
    return (
      <div style={{ padding: 16, color: "var(--text-dim)", fontSize: 13, textAlign: "center" }}>
        Loading...
      </div>
    );
  }

  return (
    <div style={{ padding: "16px 20px", maxWidth: 520 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650, color: "var(--text)" }}>
          企业微信 IM
        </h3>
        {onClose && (
          <button
            onClick={onClose}
            style={{
              background: "none", border: "none", color: "var(--text-muted)",
              cursor: "pointer", fontSize: 16, padding: "4px 8px",
            }}
          >
            ×
          </button>
        )}
      </div>

      {/* Enable toggle */}
      <div style={{ marginBottom: 16 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            style={{ width: 16, height: 16 }}
          />
          <span style={{ fontSize: 13, color: "var(--text)" }}>
            {enabled ? "已启用 — bot 将响应此项目的消息" : "已关闭 — 启用后绑定企业微信 bot"}
          </span>
        </label>
      </div>

      {enabled && (
        <>
          <Field
            label="Bot ID"
            value={botId}
            onChange={setBotId}
            placeholder="从企业微信 AI bot 控制台获取"
          />
          <Field
            label={hasExistingSecret ? "Bot Secret（留空则不修改）" : "Bot Secret"}
            value={botSecret}
            onChange={setBotSecret}
            placeholder={hasExistingSecret ? "留空保留现有 secret" : "从企业微信 AI bot 控制台获取"}
            type="password"
          />

          <div style={{ marginBottom: 12 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={requireMention}
                onChange={(e) => setRequireMention(e.target.checked)}
                style={{ width: 16, height: 16 }}
              />
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                群聊中需要 @提及 bot 才响应
              </span>
            </label>
          </div>

          <Field
            label="允许用户（一行一个，留空允许所有人）"
            value={allowedUsersRaw}
            onChange={setAllowedUsersRaw}
            placeholder="userid1&#10;userid2"
            multiline
          />

          {pairingCode && (
            <div style={{
              marginBottom: 12,
              padding: "8px 12px",
              background: "var(--bg-hover)",
              borderRadius: 6,
              border: "1px solid var(--border)",
            }}>
              <div style={{ fontSize: 10, color: "var(--text-dim)", marginBottom: 4 }}>配对码</div>
              <code style={{ fontSize: 18, fontWeight: 700, fontFamily: "var(--font-mono)", color: "var(--accent)" }}>
                {pairingCode}
              </code>
              <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 4 }}>
                新用户在 WeCom 中发送此配对码即可获得 bot 访问权限
              </div>
            </div>
          )}

          {sessionId && (
            <div style={{ marginBottom: 12, fontSize: 11, color: "var(--text-dim)" }}>
              Session: <code style={{ fontSize: 11, fontFamily: "var(--font-mono)" }}>{sessionId.slice(0, 12)}...</code>
              <button
                onClick={handleResetSession}
                disabled={saving}
                style={{
                  marginLeft: 10,
                  padding: "2px 8px",
                  fontSize: 10,
                  background: "var(--bg-hover)",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  color: "var(--text-muted)",
                  cursor: "pointer",
                }}
              >
                重置
              </button>
            </div>
          )}
        </>
      )}

      {error && (
        <div style={{ marginBottom: 12, padding: "6px 10px", background: "rgba(239,68,68,0.08)", borderRadius: 6, border: "1px solid rgba(239,68,68,0.3)", color: "#ef4444", fontSize: 12 }}>
          {error}
        </div>
      )}

      {success && (
        <div style={{ marginBottom: 12, padding: "6px 10px", background: "rgba(34,197,94,0.08)", borderRadius: 6, border: "1px solid rgba(34,197,94,0.3)", color: "#22c55e", fontSize: 12 }}>
          {success}
        </div>
      )}

      {enabled && (
        <button
          onClick={handleSave}
          disabled={saving}
          style={{
            width: "100%",
            padding: "8px 16px",
            background: saving ? "var(--bg-hover)" : "var(--accent)",
            border: `1px solid ${saving ? "var(--border)" : "var(--accent)"}`,
            borderRadius: 7,
            color: saving ? "var(--text-dim)" : "#fff",
            fontSize: 13,
            fontWeight: 600,
            cursor: saving ? "not-allowed" : "pointer",
          }}
        >
          {saving ? "保存中…" : "保存配置"}
        </button>
      )}
    </div>
  );
}
