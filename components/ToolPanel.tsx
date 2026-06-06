"use client";

import { useEffect, useRef } from "react";
import {
  PRESET_AGENT,
  PRESET_DEFAULT,
  PRESET_FULL,
  PRESET_WORKBENCH,
  PRESET_NONE,
  SUBAGENT_TOOL_NAME,
  getPresetFromToolEntries,
  type ToolPreset,
} from "@/lib/tool-presets";

export interface ToolEntry {
  name: string;
  description: string;
  active: boolean;
}

export { PRESET_AGENT, PRESET_DEFAULT, PRESET_FULL, PRESET_WORKBENCH, PRESET_NONE, type ToolPreset };

export function getPresetFromTools(tools: ToolEntry[]): ToolPreset {
  return getPresetFromToolEntries(tools);
}

interface Props {
  tools: ToolEntry[];
  onPreset: (preset: ToolPreset, toolNames: string[]) => void;
  onClose: () => void;
}

const PRESETS: { id: ToolPreset; label: string; desc: string; tools: string[] }[] = [
  { id: "none",    label: "Off",  desc: "No tools",                                tools: PRESET_NONE },
  { id: "default", label: "Low",  desc: "read · bash · edit · write",              tools: PRESET_DEFAULT },
  { id: "full",    label: "High", desc: "read · bash · edit · write · grep · find · ls", tools: PRESET_FULL },
  { id: "workbench", label: "Workbench", desc: "all built-in tools · warm R/Python workbench runtime", tools: PRESET_WORKBENCH },
  { id: "agent", label: "Agent", desc: "High + pi-subagents delegation", tools: PRESET_AGENT },
];

export function ToolPanel({ tools, onPreset, onClose }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const current = getPresetFromTools(tools);
  const subagentInstalled = tools.some((tool) => tool.name === SUBAGENT_TOOL_NAME);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  const currentIndex = PRESETS.findIndex(p => p.id === current);

  return (
    <div
      ref={panelRef}
      style={{
        position: "absolute",
        bottom: "calc(100% + 8px)",
        right: 0,
        zIndex: 200,
        background: "var(--bg)",
        border: "1px solid var(--border)",
        borderRadius: 10,
        boxShadow: "0 -4px 20px rgba(0,0,0,0.10)",
        width: 260,
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      {/* Segmented control */}
      <div style={{
        display: "grid",
        gridTemplateColumns: "repeat(5, 1fr)",
        background: "var(--bg-panel)",
        borderRadius: 8,
        padding: 3,
        gap: 3,
      }}>
        {PRESETS.map((preset) => {
          const isActive = current === preset.id;
          const disabled = preset.id === "agent" && !subagentInstalled;
          return (
            <button
              key={preset.id}
              onClick={() => {
                if (disabled) return;
                onPreset(preset.id, preset.tools);
                onClose();
              }}
              disabled={disabled}
              title={disabled ? "Install pi-subagents first: pi install npm:pi-subagents" : preset.desc}
              style={{
                padding: "5px 0",
                borderRadius: 6,
                border: "none",
                background: isActive ? "var(--bg)" : "transparent",
                boxShadow: isActive ? "0 1px 3px rgba(0,0,0,0.12)" : "none",
                color: isActive ? "var(--accent)" : "var(--text-muted)",
                fontWeight: isActive ? 600 : 400,
                fontSize: 12,
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled ? 0.45 : 1,
                transition: "all 0.12s",
              }}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Description of current selection */}
      <div style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.5 }}>
        {currentIndex >= 0 ? PRESETS[currentIndex].desc || "No tools enabled" : ""}
        {current === "none" && <span> — agent will not use any tools</span>}
        {!subagentInstalled && <span> — subagents unavailable, run <code style={{ fontFamily: "var(--font-mono)" }}>pi install npm:pi-subagents</code></span>}
      </div>

      {/* Track bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
        {PRESETS.map((_, i) => (
          <div
            key={i}
            style={{
              flex: 1, height: 3, borderRadius: 2,
              background: i <= currentIndex ? "var(--accent)" : "var(--border)",
              transition: "background 0.15s",
            }}
          />
        ))}
      </div>

      <div style={{ fontSize: 10, color: "var(--text-dim)" }}>
        takes effect on next turn
      </div>
    </div>
  );
}
