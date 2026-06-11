"use client";

import { useState, useEffect } from "react";

interface SaveDefaults {
  format: "png" | "pdf" | "svg";
  dpi: number;
  width: number;
  height: number;
}

interface Props {
  imageData: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  replayToken?: string | null;
  saveTargetKind?: "object" | "device" | null;
  saveDefaults?: SaveDefaults;
}

type SaveStatus = "idle" | "saving" | "saved" | "expired" | "error";

export function ImagePreviewWithSave({
  imageData,
  mimeType,
  width,
  height,
  replayToken,
  saveTargetKind,
  saveDefaults: propSaveDefaults,
}: Props) {
  const [defaults, setDefaults] = useState<SaveDefaults>(propSaveDefaults ?? { format: "pdf", dpi: 300, width: 800, height: 600 });

  useEffect(() => {
    if (propSaveDefaults) return;
    fetch("/api/settings")
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((d: { settings?: { saveFormat?: string; saveDpi?: number; saveWidth?: number; saveHeight?: number } }) => {
        if (d.settings) {
          setDefaults({
            format: (d.settings.saveFormat === "png" || d.settings.saveFormat === "svg") ? d.settings.saveFormat : "pdf",
            dpi: d.settings.saveDpi ?? 300,
            width: d.settings.saveWidth ?? 800,
            height: d.settings.saveHeight ?? 600,
          });
        }
      })
      .catch(() => {});
  }, [propSaveDefaults]);
  const [format, setFormat] = useState<"png" | "pdf" | "svg">(defaults.format);
  const [dpi, setDpi] = useState(defaults.dpi);
  const [w, setW] = useState(defaults.width);
  const [h, setH] = useState(defaults.height);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  const showSave = replayToken && saveTargetKind === "object";
  const showExpired = saveStatus === "expired";

  const handleSave = async () => {
    if (!replayToken) return;
    setSaveStatus("saving");
    setSaveError(null);
    try {
      const res = await fetch("/api/plot-kernels/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replayToken, format, dpi, width: w, height: h }),
      });
      if (res.status === 410) {
        setSaveStatus("expired");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      setSaveStatus("saved");
    } catch (e) {
      setSaveStatus("error");
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div style={{ position: "relative", display: "inline-block", maxWidth: "100%" }}>
      {/* Data URL preview; next/image does not add value here. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`data:${mimeType};base64,${imageData}`}
        alt="rendered plot"
        style={{
          maxWidth: "100%",
          height: "auto",
          borderRadius: 6,
          border: "1px solid var(--border)",
        }}
        width={width ?? undefined}
        height={height ?? undefined}
      />

      {showSave && (
        <div style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          background: "rgba(0,0,0,0.65)",
          padding: "6px 10px",
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          borderRadius: "0 0 6px 6px",
          fontSize: 11,
          color: "#e5e7eb",
          opacity: 0,
          transition: "opacity 0.15s",
        }}
          className="workbench-save-bar"
          onMouseEnter={(e) => { e.currentTarget.style.opacity = "1"; }}
        >
          {saveStatus === "saved" ? (
            <span style={{ color: "#34d399", fontWeight: 600 }}>✓ Saved</span>
          ) : showExpired ? (
            <span style={{ color: "#fbbf24" }}>Save session expired. Re-render plot.</span>
          ) : (
            <>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as "png" | "pdf" | "svg")}
                style={{
                  background: "rgba(255,255,255,0.12)", color: "#e5e7eb",
                  border: "1px solid rgba(255,255,255,0.2)", borderRadius: 4,
                  padding: "2px 4px", fontSize: 11, height: 24,
                }}
              >
                <option value="pdf">PDF</option>
                <option value="png">PNG</option>
                <option value="svg">SVG</option>
              </select>
              <label style={{ display: "flex", alignItems: "center", gap: 3 }}>
                DPI
                <input
                  type="number"
                  value={dpi}
                  onChange={(e) => setDpi(Number(e.target.value) || 300)}
                  min={72} max={1200}
                  style={{
                    width: 50, height: 24, padding: "2px 4px", fontSize: 11,
                    background: "rgba(255,255,255,0.12)", color: "#e5e7eb",
                    border: "1px solid rgba(255,255,255,0.2)", borderRadius: 4,
                  }}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 3 }}>
                W
                <input
                  type="number"
                  value={w}
                  onChange={(e) => setW(Number(e.target.value) || 800)}
                  min={100} max={8000}
                  style={{
                    width: 55, height: 24, padding: "2px 4px", fontSize: 11,
                    background: "rgba(255,255,255,0.12)", color: "#e5e7eb",
                    border: "1px solid rgba(255,255,255,0.2)", borderRadius: 4,
                  }}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 3 }}>
                H
                <input
                  type="number"
                  value={h}
                  onChange={(e) => setH(Number(e.target.value) || 600)}
                  min={100} max={8000}
                  style={{
                    width: 55, height: 24, padding: "2px 4px", fontSize: 11,
                    background: "rgba(255,255,255,0.12)", color: "#e5e7eb",
                    border: "1px solid rgba(255,255,255,0.2)", borderRadius: 4,
                  }}
                />
              </label>
              <button
                type="button"
                onClick={handleSave}
                disabled={saveStatus === "saving"}
                style={{
                  height: 24, padding: "0 12px", borderRadius: 4,
                  background: "rgba(37,99,235,0.4)", border: "1px solid rgba(37,99,235,0.6)",
                  color: "#fff", cursor: "pointer", fontSize: 11, fontWeight: 600,
                  opacity: saveStatus === "saving" ? 0.6 : 1,
                }}
              >
                {saveStatus === "saving" ? "Saving..." : "Save"}
              </button>
            </>
          )}
          {saveStatus === "error" && saveError && (
            <span style={{ color: "#f87171", marginLeft: 4 }}>{saveError}</span>
          )}
        </div>
      )}
    </div>
  );
}
