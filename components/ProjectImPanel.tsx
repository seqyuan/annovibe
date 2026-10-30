"use client";

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { CopyButton } from "@/components/CopyButton";
import { type ImGatewayStatus, formatGatewayStartedAt } from "@/lib/im/gateway-status";

const IM_GATEWAY_COMMAND = "annovibe-im-gateway";
const GATEWAY_POLL_MS = 12_000;

interface ImConfigSummary {
  enabled: boolean;
  channel: "wecom";
  botId: string;
  requireMentionInGroup: boolean;
  allowedUsers: string[];
  pairingCode: string;
  boundChatId?: string | null;
  modelProvider?: string | null;
  modelId?: string | null;
  hasSecret: boolean;
  sessionId: string | null;
}

interface Props {
  cwd: string;
  embedded?: boolean;
}

export function ProjectImPanel({ cwd, embedded = false }: Props) {
  const [config, setConfig] = useState<ImConfigSummary | null>(null);
  const [gatewayTokenPrefix, setGatewayTokenPrefix] = useState<string | null>(null);
  const [gatewayConfigured, setGatewayConfigured] = useState(false);
  const [gatewayStatus, setGatewayStatus] = useState<ImGatewayStatus | null>(null);
  const [botId, setBotId] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [requireMention, setRequireMention] = useState(false);
  const [boundChatId, setBoundChatId] = useState("");
  const [allowedUsersText, setAllowedUsersText] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const showToast = useCallback((message: string, tone: "success" | "error") => {
    if (tone === "success") {
      setSuccess(message);
      setError(null);
      setTimeout(() => setSuccess(null), 4_500);
    } else {
      setError(message);
      setSuccess(null);
    }
  }, []);

  const loadGatewayStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/im/gateway-status", { cache: "no-store" });
      const data = await res.json() as { gateway?: ImGatewayStatus; error?: string };
      if (!res.ok || !data.gateway) return;
      setGatewayStatus(data.gateway);
    } catch {
      // ignore transient poll failures
    }
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/im/project?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
      const data = await res.json() as ImConfigSummary & {
        gatewayTokenPrefix?: string | null;
        gatewayConfigured?: boolean;
        error?: string;
      };
      if (!res.ok || !("enabled" in data)) throw new Error(data.error ?? `HTTP ${res.status}`);
      const { gatewayTokenPrefix: nextPrefix = null, gatewayConfigured: nextConfigured = false } = data;
      setConfig(data);
      setGatewayTokenPrefix(nextPrefix);
      setGatewayConfigured(nextConfigured);
      setBotId(data.botId);
      setRequireMention(data.requireMentionInGroup);
      setBoundChatId(data.boundChatId ?? "");
      setAllowedUsersText(data.allowedUsers.join("\n"));
      setBotSecret("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setLoading(false);
    }
  }, [cwd, showToast]);

  useEffect(() => { void loadConfig(); }, [loadConfig]);

  useEffect(() => {
    if (!config?.enabled) {
      setGatewayStatus(null);
      return;
    }
    void loadGatewayStatus();
    const timer = setInterval(() => { void loadGatewayStatus(); }, GATEWAY_POLL_MS);
    return () => clearInterval(timer);
  }, [config?.enabled, loadGatewayStatus]);

  const saveConfig = useCallback(async (patch: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch("/api/im/project", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, config: patch }),
      });
      const data = await res.json() as ImConfigSummary & {
        gatewayTokenPrefix?: string | null;
        gatewayConfigured?: boolean;
        sessionId?: string | null;
        error?: string;
      };
      if (!res.ok || !("enabled" in data)) throw new Error(data.error ?? `HTTP ${res.status}`);
      const { gatewayTokenPrefix: nextPrefix = null, gatewayConfigured: nextConfigured = false } = data;
      setConfig(data);
      setGatewayTokenPrefix(nextPrefix);
      setGatewayConfigured(nextConfigured);
      setBotSecret("");
      showToast("IM settings saved.", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSaving(false);
    }
  }, [cwd, showToast]);

  const handleEnabledChange = useCallback((enabled: boolean) => {
    void saveConfig({
      enabled,
      botId: botId.trim(),
      botSecret: botSecret.trim() || undefined,
      requireMentionInGroup: requireMention,
      boundChatId: boundChatId.trim() || null,
      allowedUsers: parseAllowedUsers(allowedUsersText),
    });
  }, [botId, botSecret, requireMention, boundChatId, allowedUsersText, saveConfig]);

  const handleSave = useCallback(() => {
    void saveConfig({
      enabled: config?.enabled ?? false,
      botId: botId.trim(),
      botSecret: botSecret.trim() || undefined,
      requireMentionInGroup: requireMention,
      boundChatId: boundChatId.trim() || null,
      allowedUsers: parseAllowedUsers(allowedUsersText),
    });
  }, [config?.enabled, botId, botSecret, requireMention, boundChatId, allowedUsersText, saveConfig]);

  const handleRegenerateCode = useCallback(() => {
    void saveConfig({ regeneratePairingCode: true });
  }, [saveConfig]);

  const resetImThread = useCallback(async () => {
    if (!config?.sessionId) return;
    const confirmed = window.confirm(
      "Reset the IM thread for this project?\n\n"
      + "This clears the stored WeCom session. Pairing and bot settings are kept. "
      + "The next IM message starts a fresh session.",
    );
    if (!confirmed) return;

    setResetting(true);
    try {
      const res = await fetch(`/api/im/session-ids?cwd=${encodeURIComponent(cwd)}`, { method: "DELETE" });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setConfig((prev) => prev ? { ...prev, sessionId: null } : null);
      showToast("IM thread reset.", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setResetting(false);
    }
  }, [config?.sessionId, cwd, showToast]);

  if (loading && !config) {
    return <EmptyState label="Loading IM settings..." />;
  }

  const enabled = config?.enabled ?? false;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: embedded ? 12 : 0 }}>
      <div style={{ border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-panel)", padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
        <SwitchToggle
          label="WeCom bot for this project"
          description={enabled
            ? "启动 im-gateway 后即可通过企业微信 AI bot 与此项目交互。"
            : "关闭 — 开启后可绑定企业微信 bot 到此项目。"}
          checked={enabled}
          disabled={saving}
          onChange={handleEnabledChange}
        />

        {enabled ? (
          <>
            {gatewayStatus ? (
              <GatewayStatusPill status={gatewayStatus} />
            ) : null}

            <Field label="Bot ID" value={botId} onChange={setBotId} placeholder="从企业微信 AI bot 控制台获取" />
            <Field
              label={config?.hasSecret ? "Bot Secret（留空则不修改）" : "Bot Secret"}
              value={botSecret}
              onChange={setBotSecret}
              placeholder={config?.hasSecret ? "留空保留现有 secret" : "从企业微信 AI bot 控制台获取"}
              secret
            />

            <SwitchToggle
              label="群聊中需要 @提及 bot 才响应"
              description="开启后，群聊中用户必须 @bot 才会被处理。"
              checked={requireMention}
              disabled={saving}
              compact
              onChange={setRequireMention}
            />

            <Field label="绑定群聊 ID（可选）" value={boundChatId} onChange={setBoundChatId} placeholder="限制仅此群聊可交互" />

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, color: "var(--text-muted)" }}>
              <span>允许用户 ID（一行一个）</span>
              <textarea
                value={allowedUsersText}
                onChange={(e) => setAllowedUsersText(e.target.value)}
                rows={3}
                style={textareaStyle}
                placeholder="用户也可通过配对码自助授权"
              />
            </label>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <ActionButton primary disabled={saving} onClick={handleSave}>
                {saving ? "保存中…" : "保存 IM 配置"}
              </ActionButton>
              <ActionButton disabled={saving} onClick={handleRegenerateCode}>
                重新生成配对码
              </ActionButton>
            </div>
          </>
        ) : null}
      </div>

      {enabled && config ? (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-panel)", padding: 12, fontSize: 11, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 8 }}>
          <CopyRow label="配对码" value={config.pairingCode} copyLabel="复制配对码" />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div>
              <strong style={{ color: "var(--text)" }}>IM session:</strong>{" "}
              {config.sessionId ? `${config.sessionId.slice(0, 12)}…` : "尚未启动"}
            </div>
            {config.sessionId ? (
              <ActionButton danger disabled={saving || resetting} onClick={() => void resetImThread()}>
                {resetting ? "重置中…" : "重置 IM thread"}
              </ActionButton>
            ) : null}
          </div>
          <div><strong style={{ color: "var(--text)" }}>Gateway token:</strong> {gatewayTokenPrefix ? `已生成 · ${gatewayTokenPrefix}…` : gatewayConfigured ? "已生成" : "未生成"}</div>
          <CopyRow label="Gateway 启动命令" value={IM_GATEWAY_COMMAND} copyLabel="复制命令" mono />
          <div style={{ lineHeight: 1.55, color: "var(--text-dim)" }}>
            启动 <code style={codeStyle}>annovibe</code> 后，在<strong style={{ color: "var(--text-muted)", fontWeight: 600 }}>同一 Linux 账户</strong>中运行{" "}
            <code style={codeStyle}>{IM_GATEWAY_COMMAND}</code>。
            Gateway 通过本地 API 读取已启用的项目配置和 bot secret —— 无需手动复制文件。
          </div>
          <div style={{ lineHeight: 1.55, color: "var(--text-dim)" }}>
            配置文件: <code style={codeStyle}>{"<project>"}/.annovibe/im.json</code>　·　Secrets: <code style={codeStyle}>~/.pi/agent/im-secrets/</code>
          </div>

          {error && (
            <div style={{ padding: "6px 10px", background: "rgba(239,68,68,0.08)", borderRadius: 6, border: "1px solid rgba(239,68,68,0.3)", color: "#ef4444", fontSize: 12 }}>
              {error}
            </div>
          )}
          {success && (
            <div style={{ padding: "6px 10px", background: "rgba(34,197,94,0.08)", borderRadius: 6, border: "1px solid rgba(34,197,94,0.3)", color: "#22c55e", fontSize: 12 }}>
              {success}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function GatewayStatusPill({ status }: { status: ImGatewayStatus }) {
  const startedLabel = formatGatewayStartedAt(status.startedAt);
  const detail = status.alive && status.pid
    ? `pid ${status.pid}${startedLabel ? ` · since ${startedLabel}` : ""}`
    : startedLabel
      ? `last started ${startedLabel}`
      : "在同一个 Linux 账户下运行 annovibe-im-gateway";

  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "8px 10px",
        borderRadius: 8,
        border: `1px solid ${toneBorder(status.tone)}`,
        background: toneBackground(status.tone),
      }}
    >
      <span
        aria-hidden
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          marginTop: 4,
          flexShrink: 0,
          background: toneDot(status.tone),
        }}
      />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 11, fontWeight: 650, color: toneText(status.tone) }}>{status.label}</div>
        <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 3, lineHeight: 1.45 }}>{detail}</div>
      </div>
    </div>
  );
}

function CopyRow({ label, value, copyLabel, mono }: { label: string; value: string; copyLabel: string; mono?: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <div style={{ minWidth: 0 }}>
        <strong style={{ color: "var(--text)" }}>{label}:</strong>{" "}
        <code style={{ ...codeStyle, ...(mono ? { wordBreak: "break-all" } : {}) }}>{value}</code>
      </div>
      <CopyButton
        text={value}
        label={copyLabel}
      />
    </div>
  );
}

function toneBorder(tone: ImGatewayStatus["tone"]): string {
  if (tone === "running") return "rgba(34,197,94,0.28)";
  if (tone === "stale") return "rgba(245,158,11,0.28)";
  return "rgba(248,113,113,0.28)";
}

function toneBackground(tone: ImGatewayStatus["tone"]): string {
  if (tone === "running") return "rgba(34,197,94,0.08)";
  if (tone === "stale") return "rgba(245,158,11,0.08)";
  return "rgba(248,113,113,0.08)";
}

function toneDot(tone: ImGatewayStatus["tone"]): string {
  if (tone === "running") return "#22c55e";
  if (tone === "stale") return "#f59e0b";
  return "#f87171";
}

function toneText(tone: ImGatewayStatus["tone"]): string {
  if (tone === "running") return "#22c55e";
  if (tone === "stale") return "#f59e0b";
  return "#f87171";
}

function SwitchToggle({ label, description, checked, disabled, compact, onChange }: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: compact ? "2px 0" : "10px 12px",
        borderRadius: compact ? 0 : 8,
        border: compact ? "none" : `1px solid ${checked ? "color-mix(in srgb, var(--accent) 35%, var(--border))" : "var(--border)"}`,
        background: compact ? "transparent" : checked ? "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))" : "var(--bg)",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: compact ? 11 : 13, fontWeight: compact ? 500 : 650, color: "var(--text)" }}>{label}</div>
        {description ? (
          <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 4, lineHeight: 1.45 }}>{description}</div>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        style={{
          position: "relative",
          width: 44,
          height: 26,
          borderRadius: 999,
          border: "none",
          flexShrink: 0,
          background: checked ? "var(--accent)" : "color-mix(in srgb, var(--text-dim) 35%, var(--border))",
          cursor: disabled ? "default" : "pointer",
          opacity: disabled ? 0.55 : 1,
          transition: "background 0.15s",
          padding: 0,
        }}
      >
        <span
          style={{
            position: "absolute",
            top: 3,
            left: checked ? 21 : 3,
            width: 20,
            height: 20,
            borderRadius: "50%",
            background: "#fff",
            boxShadow: "0 1px 3px rgba(0,0,0,0.18)",
            transition: "left 0.15s",
          }}
        />
      </button>
    </div>
  );
}

function parseAllowedUsers(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function Field({ label, value, onChange, placeholder, secret }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secret?: boolean;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, color: "var(--text-muted)" }}>
      <span>{label}</span>
      <input
        type={secret ? "password" : "text"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={inputStyle}
      />
    </label>
  );
}

function ActionButton({ children, disabled, primary, danger, onClick }: { children: ReactNode; disabled?: boolean; primary?: boolean; danger?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} style={{
      height: 28,
      padding: "0 10px",
      borderRadius: 6,
      border: primary ? "none" : danger ? "1px solid rgba(248,113,113,0.45)" : "1px solid var(--border)",
      background: primary ? "var(--accent)" : danger ? "rgba(248,113,113,0.08)" : "var(--bg-hover)",
      color: primary ? "#fff" : danger ? "#f87171" : "var(--text)",
      fontSize: 11,
      fontWeight: primary ? 600 : 400,
      cursor: disabled ? "default" : "pointer",
      opacity: disabled ? 0.55 : 1,
    }}>
      {children}
    </button>
  );
}

function EmptyState({ label }: { label: string }) {
  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-panel)", padding: "18px 10px", color: "var(--text-dim)", fontSize: 12, textAlign: "center" }}>
      {label}
    </div>
  );
}

const codeStyle: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: "0.95em",
};

const inputStyle: CSSProperties = {
  height: 30,
  padding: "0 8px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  fontFamily: "var(--font-mono)",
};

const textareaStyle: CSSProperties = {
  padding: "8px",
  borderRadius: 6,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  fontFamily: "var(--font-mono)",
  resize: "vertical",
};
