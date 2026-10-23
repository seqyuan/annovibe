"use client";

import React, { useRef, useState, useCallback, useEffect, useImperativeHandle, useMemo, forwardRef, KeyboardEvent } from "react";
import { MEMORY_TOOL_NAMES, type MemoryToolName, type ToolPreset } from "@/lib/tool-presets";
import { browsePromptHistoryBackward, browsePromptHistoryForward, isBrowsingPromptHistory, resetPromptHistoryBrowse } from "@/lib/composer-input-history";
import { clearDraft, getDraft, setDraft } from "@/lib/draft-store";
import type { SlashCommandInfo } from "@/lib/types";
import {
  extractAtQuery,
  filterFileEntries,
  formatAtCompletion,
  type AtQueryMatch,
  type FileIndexEntry,
} from "@/lib/file-fuzzy";

export interface AttachedImage {
  data: string;   // base64, no prefix
  mimeType: string;
  previewUrl: string; // object URL for display
}

export interface AttachedDocument {
  data: ArrayBuffer;
  fileName: string;
  mimeType: string;
  size: number;
  extractedText?: string;
  extractionError?: string;
  truncated?: boolean;
}

interface ModelOption {
  provider: string;
  modelId: string;
  name: string;
  input?: string[];
}

interface Props {
  onSend: (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => void;
  onAbort: () => void;
  onSteer?: (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => void;
  onFollowUp?: (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => void;
  onBash?: (command: string, excludeFromContext: boolean) => void;
  bashRunning?: boolean;
  isStreaming: boolean;
  model?: { provider: string; modelId: string } | null;
  modelNames?: Record<string, string>;
  modelList?: { id: string; name: string; provider: string; input?: string[] }[];
  onModelChange?: (provider: string, modelId: string) => void;
  onCompact?: () => void;
  onAbortCompaction?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
  compactInfo?: string | null;
  toolPreset?: ToolPreset;
  sessionKind?: "workbench" | "chat" | null;
  onToolPresetChange?: (preset: ToolPreset) => void;
  memoryTools?: MemoryToolName[];
  onMemoryToolsChange?: (tools: MemoryToolName[]) => void;
  thinkingLevel?: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  onThinkingLevelChange?: (level: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh") => void;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  retryInfo?: { attempt: number; maxAttempts: number; errorMessage?: string } | null;
  cornerBadge?: React.ReactNode;
  promptHistory?: string[];
  sessionHistoryKey?: string | null;
  draftKey?: string | null;
  slashCommands?: SlashCommandInfo[];
  /** Session working directory — enables the @ file autocomplete menu. */
  cwd?: string;
  activeFilePath?: string | null;
  onDismissFileContext?: () => void;
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (text: string) => void;
  setText: (text: string) => void;
  addImages: (files: File[]) => void;
  addBase64Images: (images: Array<{ data: string; mimeType: string }>) => void;
  addFiles: (files: File[]) => void;
}

const TOOL_PRESETS = ["off", "default", "full", "agent"] as const;
const TOOL_PRESET_MAP: Record<typeof TOOL_PRESETS[number], ToolPreset> = { off: "none", default: "default", full: "full", agent: "agent" };
const TOOL_PRESET_DESC: Record<typeof TOOL_PRESETS[number], string> = {
  off: "无工具，纯聊天",
  default: "4 项内置工具",
  full: "全部内置工具",
  agent: "High + 子代理",
};

const MEMORY_TOOL_META: Record<MemoryToolName, { label: string; description: string }> = {
  retain: { label: "retain", description: "保存稳定事实或决策到项目记忆" },
  recall: { label: "recall", description: "检索项目记忆中的相关上下文" },
  reflect: { label: "reflect", description: "基于已存记忆做综合回应" },
};

const THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh"] as const;
const THINKING_LEVEL_DESC: Record<typeof THINKING_LEVELS[number], string> = {
  auto: "沿用 pi 默认设置",
  off: "关闭推理",
  minimal: "最少推理",
  low: "低强度推理",
  medium: "中等推理",
  high: "高强度推理",
  xhigh: "最高强度推理",
};

interface SlashMenuItem {
  command: string;
  label: string;
  description: string;
  kind: "native" | "shortcut" | "dynamic";
  source?: SlashCommandInfo["source"];
  dormant?: boolean;
}

const EMPTY_PROMPT_HISTORY: string[] = [];

const SLASH_MENU_ITEMS: SlashMenuItem[] = [
  { command: "/compact", label: "/compact", description: "压缩当前上下文", kind: "native" },
  { command: "/init", label: "/init", description: "快捷插入，交给模型处理初始化任务", kind: "shortcut" },
  { command: "/memory", label: "/memory", description: "快捷插入，交给模型处理项目记忆任务", kind: "shortcut" },
];

function DocAttachmentPreview({ doc, onRemove }: { doc: AttachedDocument; onRemove: () => void }) {
  const ext = doc.fileName.split(".").pop()?.toLowerCase() ?? "";
  const icon = getDocIcon(ext);
  const sizeStr = formatDocSize(doc.size);

  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 10px 5px 7px",
        background: "var(--bg-panel)",
        border: "1px solid var(--border)",
        borderRadius: 6,
        maxWidth: 200,
      }}
      title={doc.fileName}
    >
      <span style={{ color: icon.color, fontSize: 14, flexShrink: 0 }}>{icon.emoji}</span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div
          style={{
            fontSize: 11,
            color: "var(--text)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            lineHeight: 1.3,
          }}
        >
          {doc.fileName}
        </div>
        <div style={{ fontSize: 10, color: "var(--text-dim)", lineHeight: 1.3 }}>
          {ext.toUpperCase()} · {sizeStr}{doc.extractionError ? " · no text" : doc.truncated ? " · truncated" : doc.extractedText ? " · text" : ""}
        </div>
      </div>
      <button
        onClick={onRemove}
        style={{
          flexShrink: 0,
          width: 14,
          height: 14,
          borderRadius: "50%",
          background: "var(--bg-hover)",
          border: "none",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          padding: 0,
          color: "var(--text-dim)",
        }}
        onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; }}
      >
        <svg width="7" height="7" viewBox="0 0 7 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <line x1="1" y1="1" x2="6" y2="6" /><line x1="6" y1="1" x2="1" y2="6" />
        </svg>
      </button>
    </div>
  );
}

function getDocIcon(ext: string): { emoji: string; color: string } {
  switch (ext) {
    case "pdf": return { emoji: "📄", color: "#ef4444" };
    case "docx":
    case "doc": return { emoji: "📝", color: "#3b82f6" };
    case "xlsx":
    case "xls": return { emoji: "📊", color: "#22c55e" };
    case "pptx":
    case "ppt": return { emoji: "📽", color: "#f97316" };
    default: return { emoji: "📎", color: "var(--text-muted)" };
  }
}

function formatDocSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const DOCUMENT_TEXT_MAX_CHARS = 60_000;

function truncateDocumentText(text: string): { text: string; truncated: boolean } {
  const clean = text.replace(/\r\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
  if (clean.length <= DOCUMENT_TEXT_MAX_CHARS) return { text: clean, truncated: false };
  return {
    text: `${clean.slice(0, DOCUMENT_TEXT_MAX_CHARS)}\n\n[truncated after ${DOCUMENT_TEXT_MAX_CHARS} characters]`,
    truncated: true,
  };
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

async function extractPdfText(arrayBuffer: ArrayBuffer): Promise<string> {
  const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs") as typeof import("pdfjs-dist");
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
    import.meta.url
  ).toString();
  const doc = await pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise;
  const pages: string[] = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
    const page = await doc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const text = textContent.items
      .map((item) => "str" in item ? item.str : "")
      .filter(Boolean)
      .join(" ");
    if (text.trim()) pages.push(`Page ${pageNum}\n${text}`);
  }
  return pages.join("\n\n");
}

async function extractDocxText(arrayBuffer: ArrayBuffer): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(arrayBuffer);
  const parts = [
    "word/document.xml",
    ...Object.keys(zip.files)
      .filter((name) => /^word\/(footnotes|endnotes|comments)\.xml$/i.test(name))
      .sort(),
  ];
  const chunks: string[] = [];
  for (const part of parts) {
    const file = zip.file(part);
    if (!file) continue;
    const xml = await file.async("string");
    const withBreaks = xml
      .replace(/<w:(br|cr)[^>]*\/>/g, "\n")
      .replace(/<\/w:p>/g, "\n");
    const matches = [...withBreaks.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)];
    chunks.push(...matches.map((match) => decodeXmlText(match[1])));
  }
  return chunks.join("").replace(/[ \t]+\n/g, "\n");
}

async function extractXlsxText(arrayBuffer: ArrayBuffer): Promise<string> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(arrayBuffer, { type: "array" });
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const csv = XLSX.utils.sheet_to_csv(sheet);
    return `Sheet: ${name}\n${csv}`;
  }).join("\n\n");
}

async function extractPptxText(arrayBuffer: ArrayBuffer): Promise<string> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(arrayBuffer);
  const slideFiles = Object.keys(zip.files)
    .map((name) => ({ name, match: /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name) }))
    .filter((item): item is { name: string; match: RegExpExecArray } => item.match !== null)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]));
  const slides: string[] = [];
  for (const { name, match } of slideFiles) {
    const xml = await zip.file(name)!.async("string");
    const texts = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
      .map((m) => decodeXmlText(m[1]).trim())
      .filter(Boolean);
    if (texts.length) slides.push(`Slide ${match[1]}\n${texts.join("\n")}`);
  }
  return slides.join("\n\n");
}

async function extractDocumentText(file: File, arrayBuffer: ArrayBuffer): Promise<Pick<AttachedDocument, "extractedText" | "extractionError" | "truncated">> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  try {
    let raw = "";
    if (file.type.startsWith("text/") || ["csv", "tsv", "md", "txt", "json", "xml"].includes(ext)) {
      raw = new TextDecoder("utf-8").decode(arrayBuffer);
    } else if (ext === "pdf" || file.type === "application/pdf") {
      raw = await extractPdfText(arrayBuffer);
    } else if (ext === "docx") {
      raw = await extractDocxText(arrayBuffer);
    } else if (ext === "xlsx") {
      raw = await extractXlsxText(arrayBuffer);
    } else if (ext === "pptx") {
      raw = await extractPptxText(arrayBuffer);
    } else {
      return { extractionError: "Text extraction is not supported for this file type" };
    }
    const { text, truncated } = truncateDocumentText(raw);
    if (!text) return { extractionError: "No extractable text found" };
    return { extractedText: text, truncated };
  } catch (error) {
    return { extractionError: error instanceof Error ? error.message : String(error) };
  }
}

function useIsMobile(breakpoint = 768): boolean {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [breakpoint]);

  return isMobile;
}

export const ChatInput = forwardRef<ChatInputHandle, Props>(function ChatInput({
  onSend, onAbort, onSteer, onFollowUp, isStreaming, onBash, bashRunning, model, modelNames, modelList, onModelChange,
  onCompact, onAbortCompaction, isCompacting, compactError, compactInfo, toolPreset, sessionKind, onToolPresetChange,
  memoryTools, onMemoryToolsChange,
  thinkingLevel, onThinkingLevelChange, availableThinkingLevels, thinkingLevelMap,
  retryInfo,
  cornerBadge,
  promptHistory,
  sessionHistoryKey,
  draftKey,
  slashCommands,
  cwd,
  activeFilePath,
  onDismissFileContext,
}: Props, ref) {
  const [value, setValue] = useState<string>(() => getDraft(draftKey)?.value ?? "");
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [modelMenuPane, setModelMenuPane] = useState<"root" | "model" | "effort">("root");
  const [modelDropdownRect, setModelDropdownRect] = useState<{ top: number; left: number; width: number } | null>(null);
  const [slashDropdownOpen, setSlashDropdownOpen] = useState(false);
  const [atQuery, setAtQuery] = useState<AtQueryMatch | null>(null);
  const [atMenuOpen, setAtMenuOpen] = useState(false);
  const [atActiveIndex, setAtActiveIndex] = useState(0);
  const [fileIndex, setFileIndex] = useState<{ cwd: string; entries: FileIndexEntry[]; truncated: boolean } | null>(null);
  const [fileIndexLoading, setFileIndexLoading] = useState(false);
  const [atServerResults, setAtServerResults] = useState<{ query: string; entries: FileIndexEntry[] } | null>(null);
  const atQueryKeyRef = useRef("");
  const [memoryDropdownOpen, setMemoryDropdownOpen] = useState(false);
  const [toolDropdownOpen, setToolDropdownOpen] = useState(false);
  const [thinkingDropdownOpen, setThinkingDropdownOpen] = useState(false);
  const [mobileOverflowOpen, setMobileOverflowOpen] = useState(false);
  const [subagentsReady, setSubagentsReady] = useState<boolean | null>(null);
  // Keep a per-session draft so switching away and back does not lose text.
  useEffect(() => {
    if (!draftKey) return;
    setDraft(draftKey, { value });
  }, [draftKey, value]);

  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  const [attachedDocs, setAttachedDocs] = useState<AttachedDocument[]>([]);
  const isMobile = useIsMobile();
  const mobileSecondaryLabelStyle = isMobile ? { display: "none" as const } : undefined;
  const mobileCompactButtonSize = isMobile ? 28 : 32;
  const mobileCompactButtonPadding = isMobile ? "6px 8px" : "8px 12px";
  const showMobileSecondaryMenu = isMobile && !isStreaming;
  const mobileOverflowIconColor = mobileOverflowOpen ? "var(--text)" : "var(--text-muted)";
  const mobileCardButtonStyle: React.CSSProperties = {
    padding: "7px 8px",
    borderRadius: 8,
    background: "var(--bg-panel)",
    border: "1px solid var(--border)",
    width: "100%",
    textAlign: "left",
    cursor: "pointer",
  };
  const mobileComposerStyle: React.CSSProperties = isMobile ? {
    position: "sticky",
    bottom: 0,
    zIndex: 30,
    padding: "8px 0 calc(env(safe-area-inset-bottom, 0px) + 8px)",
    background: "linear-gradient(to top, color-mix(in srgb, var(--bg) 96%, transparent), color-mix(in srgb, var(--bg) 86%, transparent))",
    backdropFilter: "blur(10px)",
    WebkitBackdropFilter: "blur(10px)",
    borderTop: "1px solid color-mix(in srgb, var(--border) 65%, transparent)",
  } : {
    flexShrink: 0,
    background: "transparent",
    padding: "0 16px 8px",
    paddingRight: 52,
  };
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const modelDropdownPanelRef = useRef<HTMLDivElement>(null);
  const slashDropdownRef = useRef<HTMLDivElement>(null);
  const atMenuRef = useRef<HTMLDivElement>(null);
  const memoryDropdownRef = useRef<HTMLDivElement>(null);
  const toolDropdownRef = useRef<HTMLDivElement>(null);
  const thinkingDropdownRef = useRef<HTMLDivElement>(null);
  const mobileOverflowRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);

  const insertTextAtCursor = useCallback((text: string) => {
    const ta = textareaRef.current;
    if (!ta) {
      setValue((v) => v + (v ? " " : "") + text);
      return;
    }
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    const before = ta.value.slice(0, start);
    const after = ta.value.slice(end);
    const sep = before.length > 0 && !before.endsWith(" ") && !before.endsWith("\n") ? " " : "";
    const newVal = before + sep + text + after;
    setValue(newVal);
    requestAnimationFrame(() => {
      const next = textareaRef.current;
      if (!next) return;
      const pos = start + sep.length + text.length;
      next.setSelectionRange(pos, pos);
      next.focus();
      next.style.height = "auto";
      next.style.height = `${Math.min(next.scrollHeight, 200)}px`;
    });
  }, []);

  useImperativeHandle(ref, () => ({
    insertIfEmpty(text: string) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (current.trim()) return;
      setValue(text);
      requestAnimationFrame(() => {
        if (!ta) return;
        ta.focus();
        ta.style.height = "auto";
        ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
        });
    },
    insertText(text: string) {
      insertTextAtCursor(text);
    },
    setText(text: string) {
      setValue(text);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.style.height = "auto";
        ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
        ta.setSelectionRange(text.length, text.length);
      });
    },
    addImages(files: File[]) {
      processImageFiles(files);
    },
    addBase64Images(images) {
      // Restore attachments after a failed send (prompt recovery).
      setAttachedImages((prev) => [
        ...prev,
        ...images.map((image) => ({
          data: image.data,
          mimeType: image.mimeType,
          previewUrl: `data:${image.mimeType};base64,${image.data}`,
        })),
      ]);
    },
    addFiles(files: File[]) {
      processFiles(files);
    },
  }));

  const processImageFiles = useCallback(async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (!imageFiles.length) return;
    const newImages = await Promise.all(
      imageFiles.map(
        (file) =>
          new Promise<AttachedImage>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const result = reader.result as string;
              const base64 = result.split(",")[1];
              resolve({ data: base64, mimeType: file.type, previewUrl: URL.createObjectURL(file) });
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
      )
    );
    setAttachedImages((prev) => [...prev, ...newImages]);
  }, []);

  const processFiles = useCallback(async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    const docFiles = files.filter((f) => !f.type.startsWith("image/"));

    // Process images
    if (imageFiles.length) {
      processImageFiles(imageFiles);
    }

    // Process documents
    if (docFiles.length) {
      const newDocs = await Promise.all(
        docFiles.map(
          (file) =>
            new Promise<AttachedDocument>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = async () => {
                const data = reader.result as ArrayBuffer;
                const extraction = await extractDocumentText(file, data);
                resolve({
                  data,
                  fileName: file.name,
                  mimeType: file.type || "application/octet-stream",
                  size: file.size,
                  ...extraction,
                });
              };
              reader.onerror = reject;
              reader.readAsArrayBuffer(file);
            })
        )
      );
      setAttachedDocs((prev) => [...prev, ...newDocs]);
    }
  }, [processImageFiles]);

  const removeImage = useCallback((index: number) => {
    setAttachedImages((prev) => {
      const next = [...prev];
      URL.revokeObjectURL(next[index].previewUrl);
      next.splice(index, 1);
      return next;
    });
  }, []);

  const removeDoc = useCallback((index: number) => {
    setAttachedDocs((prev) => {
      const next = [...prev];
      next.splice(index, 1);
      return next;
    });
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachedImages((prev) => {
      prev.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      return [];
    });
    setAttachedDocs([]);
  }, []);

  // Build model options: prefer modelList (has provider info), fallback to modelNames.
  const modelOptions: ModelOption[] = (() => {
    if (modelList && modelList.length > 0) {
      return modelList.map((m) => ({ provider: m.provider, modelId: m.id, name: m.name, input: m.input }));
    }
    return Object.entries(modelNames ?? {}).map(([modelId, name]) => ({
      provider: model?.provider ?? "unknown",
      modelId,
      name,
    }));
  })();

  // Group options by provider, preserving insertion order.
  const modelsByProvider: { provider: string; options: ModelOption[] }[] = [];
  for (const opt of modelOptions) {
    const group = modelsByProvider.find((g) => g.provider === opt.provider);
    if (group) group.options.push(opt);
    else modelsByProvider.push({ provider: opt.provider, options: [opt] });
  }

  // Keep an unset session visibly unset, matching DSH's explicit picker state.
  const currentName = model
    ? (modelOptions.find((o) => o.modelId === model.modelId && o.provider === model.provider)?.name ?? model.modelId)
    : null;

  const currentModelOption = model
    ? modelOptions.find((o) => o.modelId === model.modelId && o.provider === model.provider)
    : modelOptions[0];
  const currentModelSupportsImages = currentModelOption?.input?.includes("image") ?? true;
  const imageUnsupported = attachedImages.length > 0 && currentModelOption?.input !== undefined && !currentModelSupportsImages;
  const hasSendContent = !!value.trim() || attachedImages.length > 0 || attachedDocs.length > 0;
  const trimmedComposerValue = value.trim();
  const bashMode = attachedImages.length === 0 && attachedDocs.length === 0 && trimmedComposerValue.startsWith("!");
  const bashExclude = bashMode && trimmedComposerValue.startsWith("!!");
  const canSend = hasSendContent && !imageUnsupported;
  const slashMenuItems = onCompact ? SLASH_MENU_ITEMS : SLASH_MENU_ITEMS.filter((item) => item.command !== "/compact");
  const nativeSlashItems = slashMenuItems.filter((item) => item.kind === "native");
  const shortcutSlashItems = slashMenuItems.filter((item) => item.kind === "shortcut");
  const dynamicSlashItems: SlashMenuItem[] = (() => {
    const seen = new Set(SLASH_MENU_ITEMS.map((item) => item.command));
    const items: SlashMenuItem[] = [];
    for (const command of slashCommands ?? []) {
      const slash = `/${command.name.replace(/^\/+/, "")}`;
      if (seen.has(slash)) continue;
      seen.add(slash);
      items.push({
        command: slash,
        label: slash,
        description: command.description ?? "",
        kind: "dynamic",
        source: command.source,
        dormant: command.disableModelInvocation === true,
      });
    }
    // Dormant skills stay discoverable but sort after active commands.
    return items.sort((a, b) => Number(a.dormant === true) - Number(b.dormant === true));
  })();

  const atMatches = useMemo(() => {
    if (!atQuery || !cwd) return [] as FileIndexEntry[];
    if (fileIndex?.cwd === cwd) {
      if (!fileIndex.truncated || !atQuery.query.trim()) {
        return filterFileEntries(fileIndex.entries, atQuery.query, 12);
      }
    }
    if (atServerResults?.query === atQuery.query) {
      return atServerResults.entries.slice(0, 12);
    }
    return [] as FileIndexEntry[];
  }, [atQuery, cwd, fileIndex, atServerResults]);

  const syncAtQueryFrom = useCallback((text: string, cursor: number) => {
    const match = extractAtQuery(text.slice(0, cursor));
    const key = match ? `${match.start}:${match.quoted ? 1 : 0}:${match.query}` : "";
    if (atQueryKeyRef.current !== key) {
      atQueryKeyRef.current = key;
      setAtActiveIndex(0);
    }
    setAtQuery(match);
    setAtMenuOpen(Boolean(match && cwd));
    if (!match) setAtServerResults(null);
  }, [cwd]);

  const applyAtCompletion = useCallback((entry: FileIndexEntry) => {
    const ta = textareaRef.current;
    const match = atQuery;
    if (!ta || !match) return;
    const cursor = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, match.start);
    const after = ta.value.slice(cursor);
    const inserted = formatAtCompletion(entry.path);
    setValue(before + inserted + after);
    setAtMenuOpen(false);
    setAtQuery(null);
    setAtServerResults(null);
    atQueryKeyRef.current = "";
    requestAnimationFrame(() => {
      ta.focus();
      const position = before.length + inserted.length;
      ta.setSelectionRange(position, position);
      ta.style.height = "auto";
      ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
    });
  }, [atQuery]);

  const handleValueChange = useCallback((event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.target.value;
    setValue(next);
    syncAtQueryFrom(next, event.target.selectionStart ?? next.length);
  }, [syncAtQueryFrom]);

  const syncAtCursor = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    syncAtQueryFrom(ta.value, ta.selectionStart ?? 0);
  }, [syncAtQueryFrom]);

  useEffect(() => {
    if (!atMenuOpen || !cwd) return;
    if (fileIndex?.cwd === cwd) return;
    let cancelled = false;
    setFileIndexLoading(true);
    fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}`)
      .then((res) => res.json())
      .then((data: { files?: FileIndexEntry[]; truncated?: boolean }) => {
        if (cancelled) return;
        setFileIndex({ cwd, entries: data.files ?? [], truncated: Boolean(data.truncated) });
      })
      .catch(() => {
        if (!cancelled) setFileIndex({ cwd, entries: [], truncated: false });
      })
      .finally(() => {
        if (!cancelled) setFileIndexLoading(false);
      });
    return () => { cancelled = true; };
  }, [atMenuOpen, cwd, fileIndex?.cwd]);

  const atQueryText = atQuery?.query ?? "";

  useEffect(() => {
    if (!atMenuOpen || !cwd) return;
    if (!fileIndex || fileIndex.cwd !== cwd || !fileIndex.truncated) return;
    const q = atQueryText.trim();
    if (!q) {
      setAtServerResults(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(q)}`, {
        signal: controller.signal,
      })
        .then((res) => res.json())
        .then((data: { files?: FileIndexEntry[] }) => {
          setAtServerResults({ query: q, entries: data.files ?? [] });
        })
        .catch(() => {
          // Aborted or network failure — keep the locally filtered list.
        });
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [atMenuOpen, atQueryText, cwd, fileIndex]);
  const activeMemoryTools = memoryTools ?? [];
  const displayMemoryLabel = activeMemoryTools.length > 0 ? `${activeMemoryTools.length} enabled` : "off";
  const canSelectModel = modelOptions.length > 0 && !!onModelChange;
  const canAdjustThinking = !!onThinkingLevelChange;
  const isWorkbenchSession = sessionKind === "workbench";
  const canAdjustTools = !!onToolPresetChange && !isWorkbenchSession;
  const canAdjustMemory = !!onMemoryToolsChange;
  const thinkingLabel = (() => {
    const lvl = thinkingLevel ?? "auto";
    if (lvl === "auto") return "Default";
    if (!thinkingLevelMap) return lvl;
    const mapped = thinkingLevelMap[lvl];
    return mapped != null ? mapped : lvl;
  })();
  const mobileModelSummary = currentName ?? "Select model";
  const mobileToolSummary = (toolPreset ?? "full") === "workbench"
    ? "workbench"
    : Object.entries(TOOL_PRESET_MAP).find(([, v]) => v === (toolPreset ?? "full"))?.[0] ?? "full";
  const mobileIconButtonSize = isMobile ? 26 : 32;
  const mobileIconButtonRadius = isMobile ? 7 : 9;
  const mobileToolbarGap = isMobile ? 3 : 6;
  const mobileSheetBottom = "calc(env(safe-area-inset-bottom, 0px) + 8px)";
  const mobileSheetStyle: React.CSSProperties = {
    position: "fixed",
    left: 8,
    right: 8,
    bottom: mobileSheetBottom,
    zIndex: 500,
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    boxShadow: "0 -6px 24px rgba(0,0,0,0.14)",
    overflow: "hidden",
    maxHeight: "min(60dvh, 420px)",
  };


  const mobileSheetBackdropStyle: React.CSSProperties = {
    position: "fixed",
    inset: 0,
    zIndex: 490,
    background: "rgba(15, 23, 42, 0.18)",
    backdropFilter: "blur(1.5px)",
    WebkitBackdropFilter: "blur(1.5px)",
  };

  const anyMobileSheetOpen = isMobile && (
    modelDropdownOpen || slashDropdownOpen || memoryDropdownOpen || toolDropdownOpen || thinkingDropdownOpen || mobileOverflowOpen
  );


  useEffect(() => {
    if (!imageUnsupported) setAttachmentError(null);
  }, [imageUnsupported]);

  const handleInsertSlashCommand = useCallback((command: string) => {
    if (!value.trim()) {
      setValue(command);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(command.length, command.length);
        ta.style.height = "auto";
        ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
      });
      return;
    }
    insertTextAtCursor(command);
  }, [insertTextAtCursor, value]);

  const handleSend = useCallback(() => {
    const msg = value.trim();
    if (!msg && !attachedImages.length && !attachedDocs.length) return;
    if (attachedImages.length && !currentModelSupportsImages) {
      setAttachmentError("当前模型不支持图片输入。请切换到带 image 标记的模型后再发送。");
      return;
    }
    if (isStreaming) return;
    if (bashMode) {
      if (!onBash) return;
      const command = trimmedComposerValue.replace(/^!{1,2}\s*/, "").trim();
      if (!command) return;
      onBash(command, bashExclude);
      setValue("");
      clearDraft(draftKey);
      if (textareaRef.current) textareaRef.current.style.height = "auto";
      return;
    }
    if (msg === "/compact" && !attachedImages.length && !attachedDocs.length && onCompact) {
      if (isCompacting) {
        onAbortCompaction?.();
      } else {
        onCompact();
      }
      setValue("");
      clearDraft(draftKey);
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
      return;
    }
    onSend(
      msg,
      attachedImages.length ? attachedImages : undefined,
      attachedDocs.length ? attachedDocs : undefined
    );
    setValue("");
    clearDraft(draftKey);
    clearAttachments();
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [value, attachedImages, attachedDocs, currentModelSupportsImages, isStreaming, bashMode, bashExclude, trimmedComposerValue, onBash, onSend, clearAttachments, onCompact, onAbortCompaction, isCompacting, draftKey]);

  const sendQueued = useCallback((mode: "steer" | "followup") => {
    const msg = value.trim();
    if (!msg && !attachedImages.length && !attachedDocs.length) return;
    if (attachedImages.length && !currentModelSupportsImages) {
      setAttachmentError("当前模型不支持图片输入。请切换到带 image 标记的模型后再发送。");
      return;
    }
    const imgs = attachedImages.length ? attachedImages : undefined;
    const docs = attachedDocs.length ? attachedDocs : undefined;
    if (mode === "steer" && onSteer) {
      onSteer(msg, imgs, docs);
    } else if (mode === "followup" && onFollowUp) {
      onFollowUp(msg, imgs, docs);
    }
    setValue("");
    clearDraft(draftKey);
    clearAttachments();
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }, [value, attachedImages, attachedDocs, currentModelSupportsImages, onSteer, onFollowUp, clearAttachments, draftKey]);

  const resolvedPromptHistory = promptHistory ?? EMPTY_PROMPT_HISTORY;
  const resolvedSessionHistoryKey = sessionHistoryKey ?? null;

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // @ file autocomplete takes priority over prompt history while open.
      if (atMenuOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setAtMenuOpen(false);
          atQueryKeyRef.current = "";
          return;
        }
        if (atMatches.length > 0) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setAtActiveIndex((index) => (index + 1) % atMatches.length);
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setAtActiveIndex((index) => (index - 1 + atMatches.length) % atMatches.length);
            return;
          }
          if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            applyAtCompletion(atMatches[Math.min(atActiveIndex, atMatches.length - 1)]);
            return;
          }
        }
      }

      // Arrow up: browse prompt history backward
      if (e.key === "ArrowUp" && !e.shiftKey && !e.ctrlKey && !e.metaKey && resolvedPromptHistory.length > 0) {
        const ta = textareaRef.current;
        if (!ta) return;
        const cursorPos = ta.selectionStart ?? 0;
        const textBeforeCursor = ta.value.slice(0, cursorPos);
        if (textBeforeCursor.includes("\n")) return;
        e.preventDefault();
        const result = browsePromptHistoryBackward(resolvedSessionHistoryKey, ta.value, resolvedPromptHistory);
        if (result !== null) {
          setValue(result);
          requestAnimationFrame(() => {
            ta.setSelectionRange(result.length, result.length);
          });
        }
        return;
      }

      // Arrow down: browse prompt history forward
      if (e.key === "ArrowDown" && !e.shiftKey && !e.ctrlKey && !e.metaKey && isBrowsingPromptHistory(resolvedSessionHistoryKey)) {
        e.preventDefault();
        const result = browsePromptHistoryForward(resolvedSessionHistoryKey, resolvedPromptHistory);
        if (result) {
          setValue(result.text);
          if (result.returnedToPresent) {
            requestAnimationFrame(() => {
              const ta = textareaRef.current;
              if (ta) ta.setSelectionRange(result.text.length, result.text.length);
            });
          }
        }
        return;
      }

      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        resetPromptHistoryBrowse(resolvedSessionHistoryKey);
        if (isStreaming && (onSteer || onFollowUp)) {
          sendQueued(onSteer ? "steer" : "followup");
        } else {
          handleSend();
        }
      }
    },
    [atActiveIndex, atMatches, atMenuOpen, applyAtCompletion, isStreaming, onSteer, onFollowUp, sendQueued, handleSend, resolvedPromptHistory, resolvedSessionHistoryKey]
  );

  const handleInput = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  }, []);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const fileItems = items.filter((item) => item.kind === "file" && (item.type.startsWith("image/") || item.type.includes("pdf") || item.type.includes("officedocument") || item.type.includes("msword") || item.type.includes("ms-")));
    if (!fileItems.length) return;
    e.preventDefault();
    const files = fileItems.map((item) => item.getAsFile()).filter((f): f is File => f !== null);
    processFiles(files);
  }, [processFiles]);



  // Close dropdowns on outside click / tap
  useEffect(() => {
    if (!modelDropdownOpen && !slashDropdownOpen && !atMenuOpen && !memoryDropdownOpen && !toolDropdownOpen && !thinkingDropdownOpen && !mobileOverflowOpen) return;

    const handler = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;

      const insideModelTrigger = !!dropdownRef.current?.contains(target);
      const insideModelPanel = !!modelDropdownPanelRef.current?.contains(target);
      if (!insideModelTrigger && !insideModelPanel) setModelDropdownOpen(false);

      if (!slashDropdownRef.current?.contains(target)) setSlashDropdownOpen(false);
      if (atMenuOpen && !atMenuRef.current?.contains(target) && target !== textareaRef.current) {
        setAtMenuOpen(false);
        atQueryKeyRef.current = "";
      }
      if (!memoryDropdownRef.current?.contains(target)) setMemoryDropdownOpen(false);
      if (!toolDropdownRef.current?.contains(target)) setToolDropdownOpen(false);
      if (!thinkingDropdownRef.current?.contains(target)) setThinkingDropdownOpen(false);
      if (!mobileOverflowRef.current?.contains(target)) setMobileOverflowOpen(false);
    };

    document.addEventListener("pointerdown", handler, true);
    return () => {
      document.removeEventListener("pointerdown", handler, true);
    };
  }, [modelDropdownOpen, slashDropdownOpen, atMenuOpen, memoryDropdownOpen, toolDropdownOpen, thinkingDropdownOpen, mobileOverflowOpen]);

  useEffect(() => {
    if (!onToolPresetChange) return;
    let cancelled = false;
    fetch("/api/subagents/status")
      .then((res) => res.ok ? res.json() : null)
      .then((status: { ready?: boolean } | null) => {
        if (!cancelled) setSubagentsReady(!!status?.ready);
      })
      .catch(() => {
        if (!cancelled) setSubagentsReady(false);
      });
    return () => { cancelled = true; };
  }, [onToolPresetChange]);

  // Model selector: Esc steps back pane-by-pane.
  useEffect(() => {
    if (!modelDropdownOpen) return;
    const handler = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        if (modelMenuPane !== "root") setModelMenuPane("root");
        else setModelDropdownOpen(false);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [modelDropdownOpen, modelMenuPane]);

  const checkIcon = (size: number) => (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
  );
  const chevronIcon = (size: number, extra?: React.CSSProperties) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0, ...extra }}><path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );

  const renderModelSeat = () => {
    const openMenu = (e: React.MouseEvent<HTMLElement>) => {
      if (!isMobile) {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setModelDropdownRect({ top: rect.top, left: rect.left, width: rect.width });
      }
      setSlashDropdownOpen(false);
      setMemoryDropdownOpen(false);
      setToolDropdownOpen(false);
      setThinkingDropdownOpen(false);
      setMobileOverflowOpen(false);
      setModelMenuPane("root");
      setModelDropdownOpen((v) => !v);
    };
    const closeMenu = () => { setModelDropdownOpen(false); setModelMenuPane("root"); };

    const cellHover = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = "var(--bg-hover)"; };
    const cellLeave = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = "transparent"; };
    const seatCellStyle: React.CSSProperties = {
      display: "flex", alignItems: "center", gap: 8, width: "100%", height: 40, padding: "0 10px",
      border: "none", borderRadius: 10, background: "transparent", color: "var(--text)",
      fontSize: 14, lineHeight: "22px", cursor: "pointer", textAlign: "left", fontFamily: "inherit",
    };
    const seatOptionStyle: React.CSSProperties = {
      display: "flex", alignItems: "center", gap: 8, width: "100%", minHeight: 38, padding: "6px 8px",
      border: "none", borderRadius: 10, background: "transparent", color: "var(--text)",
      textAlign: "left", cursor: "pointer", fontFamily: "inherit",
    };
    const seatGroupTitleStyle: React.CSSProperties = {
      position: "sticky", top: 0, zIndex: 1, padding: "5px 8px 3px",
      background: "var(--bg-panel)", color: "var(--text-dim)",
      fontSize: 12, lineHeight: "18px", fontWeight: 500,
    };
    const effortLevels = THINKING_LEVELS.filter((level) => {
      if (!availableThinkingLevels) return true;
      if (level === "auto") return true;
      return availableThinkingLevels.includes(level);
    });
    const moveSeatFocus = (offset: number) => {
      const panel = modelDropdownPanelRef.current;
      if (!panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]'));
      if (items.length === 0) return;
      const active = items.findIndex((el) => el === document.activeElement);
      const next = (Math.max(active, 0) + offset + items.length) % items.length;
      items[next]?.focus();
    };

    const panes = (
      <>
        {modelMenuPane === "root" && (
          <>
            <button
              onClick={() => setModelMenuPane("model")}
              role="menuitem"
              style={seatCellStyle}
              onMouseEnter={cellHover}
              onMouseLeave={cellLeave}
            >
              <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>模型</span>
              <span style={{ flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 13 }}>{mobileModelSummary}</span>
              {chevronIcon(14, { color: "var(--text-dim)" })}
            </button>
            {canAdjustThinking && currentName && (
              <button
                onClick={() => setModelMenuPane("effort")}
                role="menuitem"
                style={seatCellStyle}
                onMouseEnter={cellHover}
                onMouseLeave={cellLeave}
              >
                <span style={{ flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>推理强度</span>
                <span style={{ flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 13 }}>{thinkingLabel}</span>
                {chevronIcon(14, { color: "var(--text-dim)" })}
              </button>
            )}
          </>
        )}
        {modelMenuPane === "model" && (
          <div style={{ minHeight: 0, overflowY: "auto" }}>
            {modelsByProvider.map((group) => (
              <div key={group.provider}>
                <div style={seatGroupTitleStyle}>{group.provider}</div>
                {group.options.map((opt) => {
                  const isActive = opt.modelId === model?.modelId && opt.provider === model?.provider;
                  const capabilities = opt.input && opt.input.length > 0 ? opt.input.join(" · ") : undefined;
                  return (
                    <button
                      key={`${opt.provider}:${opt.modelId}`}
                      onClick={() => { closeMenu(); if (!isActive) onModelChange!(opt.provider, opt.modelId); }}
                      role="menuitemradio"
                      aria-checked={isActive}
                      style={seatOptionStyle}
                      onMouseEnter={cellHover}
                      onMouseLeave={cellLeave}
                    >
                      <span style={{ display: "flex", flex: 1, flexDirection: "column", minWidth: 0 }}>
                        <span style={{ overflow: "hidden", color: "inherit", fontSize: 14, lineHeight: "20px", fontWeight: 500, textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{opt.name}</span>
                        {capabilities !== undefined && (
                          <span style={{ overflow: "hidden", color: "var(--text-dim)", fontSize: 12, lineHeight: "18px", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{capabilities}</span>
                        )}
                      </span>
                      <span style={{ display: "grid", placeItems: "center", flex: "0 0 18px", color: "var(--text)" }}>
                        {isActive ? checkIcon(14) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        {modelMenuPane === "effort" && canAdjustThinking && (
          <div style={{ minHeight: 0, overflowY: "auto" }}>
            {effortLevels.map((level) => {
              const isActive = (thinkingLevel ?? "auto") === level;
              const mappedValue = level !== "auto" ? thinkingLevelMap?.[level] : undefined;
              const displayLabel = level === "auto"
                ? "Default"
                : mappedValue != null && mappedValue !== level ? mappedValue : level;
              const showOriginal = level !== "auto" && mappedValue != null && mappedValue !== level;
              return (
                <button
                  key={level}
                  onClick={() => { closeMenu(); if (!isActive) onThinkingLevelChange?.(level); }}
                  role="menuitemradio"
                  aria-checked={isActive}
                  style={seatOptionStyle}
                  onMouseEnter={cellHover}
                  onMouseLeave={cellLeave}
                >
                  <span style={{ display: "flex", flex: 1, flexDirection: "column", minWidth: 0 }}>
                    <span style={{ overflow: "hidden", color: "inherit", fontSize: 14, lineHeight: "20px", fontWeight: 500, textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {displayLabel}
                      {showOriginal && <span style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginLeft: 5 }}>({level})</span>}
                    </span>
                    <span style={{ overflow: "hidden", color: "var(--text-dim)", fontSize: 12, lineHeight: "18px", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{THINKING_LEVEL_DESC[level]}</span>
                  </span>
                  <span style={{ display: "grid", placeItems: "center", flex: "0 0 18px", color: "var(--text)" }}>
                    {isActive ? checkIcon(14) : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </>
    );

    const vw = typeof window !== "undefined" ? (window.visualViewport?.width ?? window.innerWidth) : 0;
    const vh = typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 0;
    const bottom = modelDropdownRect ? vh - modelDropdownRect.top + 6 : 0;
    const maxH = modelDropdownRect ? Math.max(120, Math.min(modelDropdownRect.top - 8, vh * 0.6)) : 240;
    const menuRight = modelDropdownRect ? Math.max(8, vw - (modelDropdownRect.left + modelDropdownRect.width)) : 0;

    return (
      <div ref={dropdownRef} style={{ position: "relative", flex: isMobile ? "1 1 160px" : undefined, minWidth: 0 }}>
        <button
          onClick={openMenu}
          disabled={isStreaming}
          title="选择模型与推理强度"
          style={{
            display: "flex", alignItems: "center", gap: 4,
            height: isMobile ? mobileCompactButtonSize : 28,
            padding: isMobile ? mobileCompactButtonPadding : "0 4px 0 8px",
            width: isMobile ? "100%" : undefined,
            maxWidth: isMobile ? "100%" : 220,
            overflow: "hidden",
            background: modelDropdownOpen ? "var(--bg-hover)" : "transparent",
            border: "none",
            borderRadius: 24,
            color: "var(--text-muted)",
            cursor: isStreaming ? "not-allowed" : "pointer",
            fontSize: isMobile ? 11 : 13,
            lineHeight: isMobile ? undefined : "20px",
            fontWeight: isMobile ? undefined : 500,
            opacity: isStreaming ? 0.5 : 1,
            transition: "background 0.12s, color 0.12s",
          }}
          onMouseEnter={(e) => {
            if (isStreaming) return;
            e.currentTarget.style.background = "var(--bg-hover)";
            e.currentTarget.style.color = "var(--text)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = modelDropdownOpen ? "var(--bg-hover)" : "transparent";
            e.currentTarget.style.color = "var(--text-muted)";
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{currentName ?? "Select model"}</span>
          {canAdjustThinking && currentName && (
            <span style={{ flex: "0 0 auto", color: "var(--text-dim)" }}>{thinkingLabel}</span>
          )}
          <svg
            width="12" height="12" viewBox="0 0 12 12" fill="none" style={{ flex: "0 0 auto", color: "var(--text-dim)", transform: modelDropdownOpen ? "rotate(180deg)" : "none", transition: "transform 120ms ease" }}
          >
            <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {modelDropdownOpen && (isMobile ? (
          <div ref={modelDropdownPanelRef} style={{ ...mobileSheetStyle, display: "flex", flexDirection: "column" }}>
            <div style={{ padding: "8px 12px 6px", borderBottom: "1px solid var(--border)", background: "var(--bg-panel)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {modelMenuPane !== "root" && (
                  <button
                    onClick={() => setModelMenuPane("root")}
                    aria-label="返回"
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      width: 24, height: 24, padding: 0, flexShrink: 0,
                      background: "none", border: "none", borderRadius: 6, color: "var(--text-muted)",
                      cursor: "pointer",
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M15 6l-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                )}
                <div style={{ fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>
                  {modelMenuPane === "model" ? "Models" : modelMenuPane === "effort" ? "推理强度" : "模型"}
                </div>
              </div>
              <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{modelMenuPane === "effort" ? thinkingLabel : mobileModelSummary}</div>
            </div>
            {panes}
          </div>
        ) : modelDropdownRect && (
          <div
            ref={modelDropdownPanelRef}
            role="menu"
            aria-label="模型与推理等级"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                moveSeatFocus(e.key === "ArrowDown" ? 1 : -1);
              }
            }}
            style={{
              position: "fixed", bottom, right: menuRight,
              zIndex: 500, background: "var(--bg-panel)", border: "1px solid var(--border)",
              borderRadius: 12, boxShadow: "0 12px 28px -10px rgba(0,0,0,0.28)",
              width: "min(240px, calc(100vw - 32px))", maxHeight: maxH,
              overflow: "hidden", display: "flex", flexDirection: "column", padding: 4,
            }}
          >
            {panes}
          </div>
        ))}
      </div>
    );
  };


  return (
    <div
      style={mobileComposerStyle}
    >
      {anyMobileSheetOpen && (
        <div
          aria-hidden
          onClick={() => {
            setModelDropdownOpen(false);
            setSlashDropdownOpen(false);
            setMemoryDropdownOpen(false);
            setToolDropdownOpen(false);
            setThinkingDropdownOpen(false);
            setMobileOverflowOpen(false);
          }}
          style={mobileSheetBackdropStyle}
        />
      )}
      {/* Hidden file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          processImageFiles(files);
          e.target.value = "";
        }}
      />
      <input
        ref={docInputRef}
        type="file"
        accept=".pdf,.docx,.xlsx,.pptx,.doc,.xls,.ppt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          processFiles(files);
          e.target.value = "";
        }}
      />
      <div style={{ maxWidth: isMobile ? "100%" : 820, margin: "0 auto", position: "relative", width: "100%", padding: isMobile ? "0 8px" : undefined, boxSizing: "border-box" }}>
        {cornerBadge && (
          <div
            style={{
              position: "absolute",
              right: 8,
              top: -22,
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              maxWidth: "min(320px, 60vw)",
              minHeight: 18,
              zIndex: 2,
              fontFamily: "var(--font-mono)",
              overflow: "hidden",
            }}
          >
            {cornerBadge}
          </div>
        )}
        {/* Retry banner */}
        {retryInfo && (
          <div style={{
            marginBottom: isMobile ? 6 : 8, padding: isMobile ? "4px 8px" : "5px 10px",
            background: "rgba(234,179,8,0.08)", border: "1px solid rgba(234,179,8,0.25)",
            borderRadius: 6, fontSize: isMobile ? 11 : 12, color: "rgba(180,130,0,0.9)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            Retrying ({retryInfo.attempt}/{retryInfo.maxAttempts})…{retryInfo.errorMessage && <span style={{ opacity: 0.7, marginLeft: 4 }}>— {retryInfo.errorMessage}</span>}
          </div>
        )}
        {/* File context badge */}
        {activeFilePath && (
          <div style={{
            marginBottom: isMobile ? 6 : 8,
            padding: isMobile ? "3px 8px" : "4px 10px",
            background: "color-mix(in srgb, var(--accent) 8%, transparent)",
            border: "1px solid color-mix(in srgb, var(--accent) 25%, transparent)",
            borderRadius: 6,
            fontSize: isMobile ? 11 : 12,
            color: "var(--text-muted)",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            maxWidth: "100%",
          }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {activeFilePath.replace(/^.*[\\/]/, "")}
            </span>
            {onDismissFileContext && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onDismissFileContext(); }}
                title="Stop including this file in context"
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--text-dim)",
                  cursor: "pointer",
                  fontSize: 14,
                  lineHeight: 1,
                  padding: "0 2px",
                  flexShrink: 0,
                }}
              >
                ×
              </button>
            )}
          </div>
        )}
        {/* Attachments preview */}
        {(attachedImages.length > 0 || attachedDocs.length > 0) && (
          <div style={{ marginBottom: 6 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
              {attachedImages.map((img, i) => (
                <div key={`img-${i}`} style={{ position: "relative", flexShrink: 0 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.previewUrl}
                    alt=""
                    style={{
                      width: 56,
                      height: 56,
                      objectFit: "cover",
                      borderRadius: 6,
                      border: `1px solid ${imageUnsupported ? "rgba(220,38,38,0.45)" : "var(--border)"}`,
                      display: "block",
                    }}
                  />
                  <button
                    onClick={() => removeImage(i)}
                    style={{
                      position: "absolute", top: -4, right: -4,
                      width: 16, height: 16, borderRadius: "50%",
                      background: "var(--bg-panel)", border: "1px solid var(--border)",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      cursor: "pointer", padding: 0, color: "var(--text-muted)",
                    }}
                  >
                    <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                      <line x1="1" y1="1" x2="7" y2="7" /><line x1="7" y1="1" x2="1" y2="7" />
                    </svg>
                  </button>
                </div>
              ))}
              {attachedDocs.map((doc, i) => (
                <DocAttachmentPreview
                  key={`doc-${i}`}
                  doc={doc}
                  onRemove={() => removeDoc(i)}
                />
              ))}
            </div>
            {(imageUnsupported || attachmentError) && (
              <div style={{
                marginTop: 6,
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontSize: isMobile ? 11 : 12,
                color: "rgba(185,28,28,0.95)",
              }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
                <span>{attachmentError ?? "当前模型不支持图片输入。请切换到带 image 标记的模型后再发送。"}</span>
              </div>
            )}
          </div>
        )}

        {/* @ file autocomplete */}
        {atMenuOpen && cwd && (
          <div
            ref={atMenuRef}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: "100%",
              marginBottom: 6,
              zIndex: 130,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "0 -6px 24px rgba(0,0,0,0.12)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                padding: "6px 10px 4px",
                fontSize: 10,
                fontWeight: 600,
                color: "var(--text-dim)",
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                borderBottom: "1px solid var(--border)",
              }}
            >
              Files
            </div>
            {fileIndexLoading && atMatches.length === 0 ? (
              <div style={{ padding: "8px 10px", fontSize: 11.5, color: "var(--text-dim)" }}>Searching files…</div>
            ) : atMatches.length === 0 ? (
              <div style={{ padding: "8px 10px", fontSize: 11.5, color: "var(--text-dim)" }}>
                {atQuery?.query ? "No matching files" : "No files"}
              </div>
            ) : (
              <div style={{ maxHeight: 260, overflowY: "auto", padding: "3px 0" }}>
                {atMatches.map((entry, index) => {
                  const slash = entry.path.lastIndexOf("/");
                  const dir = slash === -1 ? "" : entry.path.slice(0, slash + 1);
                  const name = slash === -1 ? entry.path : entry.path.slice(slash + 1);
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyAtCompletion(entry)}
                      onMouseEnter={() => setAtActiveIndex(index)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        width: "100%",
                        padding: "5px 10px",
                        background: index === atActiveIndex ? "var(--bg-hover)" : "none",
                        border: "none",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        fontSize: 12,
                        textAlign: "left",
                      }}
                    >
                      <span style={{ width: 16, flexShrink: 0, color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 12 }}>@</span>
                      <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: 2, overflow: "hidden" }}>
                        {dir && (
                          <span style={{ color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {dir}
                          </span>
                        )}
                        <span style={{ color: "var(--text)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>{name}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <div
              style={{
                padding: "4px 10px 6px",
                fontSize: 10,
                color: "var(--text-dim)",
                borderTop: "1px solid var(--border)",
              }}
            >
              ↑↓ navigate · Enter insert · Esc close
            </div>
          </div>
        )}

        {bashMode && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginBottom: 6,
              padding: "3px 9px",
              fontSize: 11,
              color: "var(--text-muted)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
            }}
          >
            <span style={{ fontFamily: "var(--font-mono)", color: "var(--accent)" }}>$</span>
            <span>Shell — {bashExclude ? "output will NOT be added to model context" : "output will be added to model context"}</span>
          </div>
        )}

        {/* Main input */}
        <div
          style={{
            display: "flex",
            gap: isMobile ? 4 : 8,
            alignItems: isMobile ? "flex-end" : "center",
            background: "var(--bg)",
            border: `1px solid ${isStreaming && (onSteer || onFollowUp)
              ? "rgba(234,179,8,0.4)"
              : "color-mix(in srgb, var(--border) 70%, transparent)"}`,
            borderRadius: isMobile ? 13 : 14,
            padding: isMobile ? "8px 8px 8px 10px" : "10px 10px 10px 14px",
            boxShadow: "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
            transition: "border-color 0.15s, background 0.15s, box-shadow 0.15s",
          } as React.CSSProperties}
        >
          <textarea
            ref={textareaRef}
            value={value}
            onChange={handleValueChange}
            onKeyDown={handleKeyDown}
            onKeyUp={syncAtCursor}
            onClick={syncAtCursor}
            onInput={handleInput}
            onPaste={handlePaste}
            placeholder={
              bashRunning
                ? "Shell command is running…"
                : isStreaming && (onSteer || onFollowUp)
                  ? "Steer 立即注入 / Follow-up 排队…"
                  : isStreaming ? "Agent is running…"
                  : bashMode ? "Shell command… (Enter to run)"
                  : "Message…"
            }
            rows={1}
            style={{
              flex: 1,
              alignSelf: isMobile ? "stretch" : undefined,
              background: "none",
              border: "none",
              outline: "none",
              resize: "none",
              color: "var(--text)",
              fontSize: 14,
              lineHeight: 1.6,
              fontFamily: "inherit",
              minHeight: 24,
              maxHeight: 200,
              overflow: "auto",
              paddingTop: isMobile ? 1 : 0,
              paddingBottom: isMobile ? 1 : 0,
            }}
          />

          {isStreaming ? (
            <div style={{ display: "flex", alignItems: "center", gap: isMobile ? 4 : 6, flexShrink: 0, alignSelf: "flex-end" }}>
              {onSteer && (
                <button
                  onClick={() => sendQueued("steer")}
                  disabled={!canSend}
                  title={imageUnsupported ? "当前模型不支持图片输入" : "打断 Agent 当前运行，立即注入消息"}
                  style={{
                    display: "flex", alignItems: "center", gap: isMobile ? 0 : 5,
                    padding: isMobile ? "6px 8px" : "7px 12px",
                    background: canSend ? "rgba(234,179,8,0.12)" : "none",
                    border: "1px solid rgba(234,179,8,0.35)",
                    borderRadius: 8,
                    color: canSend ? "rgba(180,130,0,1)" : "var(--text-dim)",
                    cursor: canSend ? "pointer" : "not-allowed",
                    fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
                    transition: "background 0.12s",
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 1 L9 5 L5 9" /><line x1="1" y1="5" x2="9" y2="5" />
                  </svg>
                  {!isMobile && "Steer"}
                </button>
              )}
              {onFollowUp && (
                <button
                  onClick={() => sendQueued("followup")}
                  disabled={!canSend}
                  title={imageUnsupported ? "当前模型不支持图片输入" : "在 Agent 完成后排队发送"}
                  style={{
                    display: "flex", alignItems: "center", gap: isMobile ? 0 : 5,
                    padding: isMobile ? "6px 8px" : "7px 12px",
                    background: canSend ? "rgba(129,140,248,0.12)" : "none",
                    border: "1px solid rgba(129,140,248,0.35)",
                    borderRadius: 8,
                    color: canSend ? "rgba(99,102,241,1)" : "var(--text-dim)",
                    cursor: canSend ? "pointer" : "not-allowed",
                    fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
                    transition: "background 0.12s",
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="5" y1="1" x2="5" y2="6" /><polyline points="2.5 3.5 5 1 7.5 3.5" />
                    <line x1="2" y1="9" x2="8" y2="9" />
                  </svg>
                  {!isMobile && "Follow-up"}
                </button>
              )}
            </div>
          ) : (
            <button
              onClick={handleSend}
              disabled={!canSend}
              title={imageUnsupported ? "当前模型不支持图片输入" : "Send"}
              style={{
                flexShrink: 0,
                alignSelf: isMobile ? "flex-end" : "flex-end",
                display: "flex", alignItems: "center", gap: isMobile ? 3 : 6,
                padding: isMobile ? "5px 9px" : "7px 14px",
                marginBottom: isMobile ? 1 : 0,
                background: canSend ? "var(--accent)" : "var(--bg-panel)",
                border: "none",
                borderRadius: 8,
                color: canSend ? "#fff" : "var(--text-dim)",
                cursor: canSend ? "pointer" : "not-allowed",
                fontSize: isMobile ? 11 : 13,
                fontWeight: 600,
                letterSpacing: "-0.01em",
                boxShadow: canSend ? "0 1px 3px rgba(37,99,235,0.25)" : "none",
                transition: "background 0.15s, box-shadow 0.15s",
              }}
            >
              <svg width={isMobile ? 13 : 14} height={isMobile ? 13 : 14} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="2" y1="7" x2="11" y2="7" />
                <polyline points="7.5 3 12 7 7.5 11" />
              </svg>
              Send
            </button>
          )}
        </div>

        {/* Bottom bar: left | center (context) | right */}
        <div className="chat-input-toolbar" style={{ marginTop: isMobile ? 5 : 8, display: "flex", alignItems: isMobile ? "flex-start" : "center", gap: mobileToolbarGap, flexWrap: isMobile ? "wrap" : "nowrap" }}>

          {/* LEFT: attach + slash commands + model selector (idle) or steer/followup toggle (streaming) */}
          <div className="chat-input-toolbar-left" style={{ flex: isMobile ? "1 1 100%" : "0 0 auto", width: isMobile ? "100%" : undefined, display: "flex", alignItems: "center", gap: isMobile ? 0 : 2, flexWrap: isMobile ? "wrap" : "nowrap", rowGap: isMobile ? 4 : 0 }}>
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming}
              title="Attach image (right-click for document)"
              style={{
                flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                width: mobileIconButtonSize, height: mobileIconButtonSize, padding: 0,
                background: "none", border: "none",
                borderRadius: mobileIconButtonRadius,
                color: attachedImages.length || attachedDocs.length ? "var(--accent)" : "var(--text-muted)",
                cursor: isStreaming ? "not-allowed" : "pointer",
                opacity: isStreaming ? 0.5 : 1,
                transition: "background 0.12s, color 0.12s",
              }}
              onMouseEnter={(e) => {
                if (isStreaming) return;
                e.currentTarget.style.background = "var(--bg-hover)";
                e.currentTarget.style.color = attachedImages.length || attachedDocs.length ? "var(--accent)" : "var(--text)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "none";
                e.currentTarget.style.color = attachedImages.length || attachedDocs.length ? "var(--accent)" : "var(--text-muted)";
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                docInputRef.current?.click();
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            <div ref={slashDropdownRef} style={{ position: "relative" }}>
                <button
                onClick={() => {
                  if (isStreaming) return;
                  setSlashDropdownOpen((v) => !v);
                  setMemoryDropdownOpen(false);
                  setModelDropdownOpen(false);
                  setToolDropdownOpen(false);
                  setMobileOverflowOpen(false);
                }}
                disabled={isStreaming}
                title="插入斜杠命令"
                style={{
                  position: "relative",
                  flexShrink: 0,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: mobileIconButtonSize, height: mobileIconButtonSize, padding: 0,
                  background: slashDropdownOpen ? "var(--bg-hover)" : "none",
                  border: "none",
                  borderRadius: mobileIconButtonRadius,
                  color: compactError ? "#ef4444" : "var(--text-muted)",
                  cursor: isStreaming ? "not-allowed" : "pointer",
                  opacity: isStreaming ? 0.5 : 1,
                  fontSize: 15,
                  fontWeight: 700,
                  fontFamily: "var(--font-mono)",
                  transition: "background 0.12s, color 0.12s",
                }}
                onMouseEnter={(e) => {
                  if (isStreaming) return;
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = compactError ? "#ef4444" : "var(--text)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = slashDropdownOpen ? "var(--bg-hover)" : "none";
                  e.currentTarget.style.color = compactError ? "#ef4444" : "var(--text-muted)";
                }}
              >
                /
                {compactError && (
                  <span
                    style={{
                      position: "absolute",
                      top: 7,
                      right: 7,
                      width: 5,
                      height: 5,
                      borderRadius: "50%",
                      background: "#ef4444",
                    }}
                  />
                )}
              </button>
              {slashDropdownOpen && (
                <div
                  style={{
                    ...(isMobile ? mobileSheetStyle : {
                      position: "absolute" as const,
                      bottom: "calc(100% + 6px)",
                      left: 0,
                      zIndex: 100,
                      minWidth: 320,
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                    }),
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      padding: "6px 10px 4px",
                      fontSize: 10,
                      fontWeight: 600,
                      color: "var(--text-dim)",
                      textTransform: "uppercase",
                      letterSpacing: "0.07em",
                      borderBottom: compactError ? "1px solid var(--border)" : "none",
                    }}
                  >
                    Commands
                  </div>
                  {compactError && (
                    <div
                      style={{
                        padding: "7px 10px",
                        fontSize: 11,
                        color: "#ef4444",
                        background: "rgba(239,68,68,0.06)",
                        borderBottom: "1px solid var(--border)",
                        lineHeight: 1.45,
                      }}
                    >
                      {compactError}
                    </div>
                  )}
                  {compactInfo && (
                    <div
                      style={{
                        padding: "7px 10px",
                        fontSize: 11,
                        color: "#34d399",
                        background: "rgba(52,211,153,0.06)",
                        borderBottom: "1px solid var(--border)",
                        lineHeight: 1.45,
                      }}
                    >
                      {compactInfo}
                    </div>
                  )}
                  {nativeSlashItems.length > 0 && (
                    <>
                      <div
                        style={{
                          padding: "6px 10px 4px",
                          fontSize: 10,
                          fontWeight: 600,
                          color: "var(--text-dim)",
                          textTransform: "uppercase",
                          letterSpacing: "0.07em",
                        }}
                      >
                        Native
                      </div>
                      {nativeSlashItems.map((item) => (
                        <button
                          key={item.command}
                          onClick={() => {
                            setSlashDropdownOpen(false);
                            if (item.command === "/compact" && isCompacting) {
                              onAbortCompaction?.();
                              return;
                            }
                            handleInsertSlashCommand(item.command);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: isMobile ? 6 : 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: "none",
                            border: "none",
                            color: item.command === "/compact" && isCompacting ? "#ef4444" : "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
                        >
                          <span style={{ width: 18, flexShrink: 0, display: "flex", justifyContent: "center", color: item.command === "/compact" && isCompacting ? "#ef4444" : "var(--text-dim)" }}>
                            {item.command === "/compact" && isCompacting ? (
                              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                                <rect x="2" y="2" width="6" height="6" rx="1" fill="currentColor" />
                              </svg>
                            ) : (
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="4 14 10 14 10 20" />
                                <polyline points="20 10 14 10 14 4" />
                                <line x1="10" y1="14" x2="3" y2="21" />
                                <line x1="21" y1="3" x2="14" y2="10" />
                              </svg>
                            )}
                          </span>
                          <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: 8 }}>
                            <span style={{ fontFamily: "var(--font-mono)", color: "var(--text)" }}>
                              {item.command === "/compact" && isCompacting ? "停止压缩" : item.label}
                            </span>
                            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
                              {item.command === "/compact" && isCompacting ? "中止当前压缩任务" : item.description}
                            </span>
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                  {shortcutSlashItems.length > 0 && (
                    <>
                      <div
                        style={{
                          marginTop: nativeSlashItems.length > 0 ? 2 : 0,
                          padding: "6px 10px 4px",
                          fontSize: 10,
                          fontWeight: 600,
                          color: "var(--text-dim)",
                          textTransform: "uppercase",
                          letterSpacing: "0.07em",
                          borderTop: nativeSlashItems.length > 0 ? "1px solid var(--border)" : "none",
                        }}
                      >
                        Prompt Shortcuts
                      </div>
                      {shortcutSlashItems.map((item) => (
                        <button
                          key={item.command}
                          onClick={() => {
                            setSlashDropdownOpen(false);
                            handleInsertSlashCommand(item.command);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: "none",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
                        >
                          <span style={{ width: 18, flexShrink: 0, display: "flex", justifyContent: "center", color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 13 }}>
                            /
                          </span>
                          <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: 8 }}>
                            <span style={{ fontFamily: "var(--font-mono)", color: "var(--text)" }}>{item.label}</span>
                            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>{item.description}</span>
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                  {dynamicSlashItems.length > 0 && (
                    <>
                      <div
                        style={{
                          marginTop: 2,
                          padding: "6px 10px 4px",
                          fontSize: 10,
                          fontWeight: 600,
                          color: "var(--text-dim)",
                          textTransform: "uppercase",
                          letterSpacing: "0.07em",
                          borderTop: "1px solid var(--border)",
                        }}
                      >
                        Skills &amp; Commands
                      </div>
                      {dynamicSlashItems.map((item) => (
                        <button
                          key={item.command}
                          onClick={() => {
                            setSlashDropdownOpen(false);
                            handleInsertSlashCommand(item.command);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: "none",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
                        >
                          <span style={{ width: 18, flexShrink: 0, display: "flex", justifyContent: "center", color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 13 }}>
                            {item.source === "skill" ? "✦" : item.source === "extension" ? "⌘" : "/"}
                          </span>
                          <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: 8 }}>
                            <span style={{ fontFamily: "var(--font-mono)", color: item.dormant ? "var(--text-dim)" : "var(--text)" }}>{item.label}</span>
                            {item.dormant && (
                              <span style={{ flexShrink: 0, padding: "0 4px", fontSize: 9, color: "var(--text-dim)", border: "1px solid var(--border)", borderRadius: 3 }}>
                                dormant
                              </span>
                            )}
                            {item.description && (
                              <span style={{ fontSize: 11, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {item.description}
                              </span>
                            )}
                          </span>
                          <span style={{ flexShrink: 0, fontSize: 9, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                            {item.source}
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
            {onMemoryToolsChange && (
              <div ref={memoryDropdownRef} style={{ position: "relative" }}>
                <button
                  onClick={() => {
                    if (isStreaming) return;
                    setMemoryDropdownOpen((v) => !v);
                    setSlashDropdownOpen(false);
                    setModelDropdownOpen(false);
                    setToolDropdownOpen(false);
                    setMobileOverflowOpen(false);
                  }}
                  disabled={isStreaming}
                  title="选择 retain / recall / reflect"
                  style={{
                    position: "relative",
                    flexShrink: 0,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 38, height: mobileCompactButtonSize, padding: 0,
                    background: memoryDropdownOpen ? "var(--bg-hover)" : "none",
                    border: "none",
                    borderRadius: isMobile ? 8 : 9,
                    color: activeMemoryTools.length > 0 ? "var(--accent)" : "var(--text-muted)",
                    cursor: isStreaming ? "not-allowed" : "pointer",
                    opacity: isStreaming ? 0.5 : 1,
                    fontSize: 13,
                    fontWeight: 700,
                    fontFamily: "var(--font-mono)",
                    transition: "background 0.12s, color 0.12s",
                  }}
                  onMouseEnter={(e) => {
                    if (isStreaming) return;
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.color = activeMemoryTools.length > 0 ? "var(--accent)" : "var(--text)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = memoryDropdownOpen ? "var(--bg-hover)" : "none";
                    e.currentTarget.style.color = activeMemoryTools.length > 0 ? "var(--accent)" : "var(--text-muted)";
                  }}
                >
                  {" >_".trim()}
                  {activeMemoryTools.length > 0 && (
                    <span
                      style={{
                        position: "absolute",
                        top: 7,
                        right: 7,
                        width: 5,
                        height: 5,
                        borderRadius: "50%",
                        background: "currentColor",
                      }}
                    />
                  )}
                </button>
                {memoryDropdownOpen && (
                  <div
                    style={{
                      ...(isMobile ? mobileSheetStyle : {
                        position: "absolute" as const,
                        bottom: "calc(100% + 6px)",
                        left: 0,
                        zIndex: 100,
                        minWidth: 280,
                        background: "var(--bg)",
                        border: "1px solid var(--border)",
                        borderRadius: 8,
                        boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                      }),
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        padding: "6px 10px 4px",
                        fontSize: 10,
                        fontWeight: 600,
                        color: "var(--text-dim)",
                        textTransform: "uppercase",
                        letterSpacing: "0.07em",
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      Memory Tools
                    </div>
                    {MEMORY_TOOL_NAMES.map((toolName) => {
                      const isActive = activeMemoryTools.includes(toolName);
                      const meta = MEMORY_TOOL_META[toolName];
                      return (
                        <button
                          key={toolName}
                          onClick={() => {
                            const next = isActive
                              ? activeMemoryTools.filter((name) => name !== toolName)
                              : [...activeMemoryTools, toolName];
                            onMemoryToolsChange(next);
                          }}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: isActive ? "var(--bg-selected)" : "none",
                            border: "none",
                            color: isActive ? "var(--text)" : "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
                        >
                          {isActive
                            ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                            : <span style={{ width: 10, flexShrink: 0 }} />}
                          <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: 8 }}>
                            <span style={{ fontFamily: "var(--font-mono)", color: "var(--text)" }}>{meta.label}</span>
                            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>{meta.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {/* Model + effort selector — mobile: full-width first row */}
            {isMobile && (canSelectModel || canAdjustThinking) && renderModelSeat()}


            {/* Mobile: three dots after model seat */}
            {isMobile && !isStreaming && (
              <>
                <div ref={mobileOverflowRef} style={{ position: "relative", flexShrink: 0 }}>
                  <button
                    onClick={() => {
                      setSlashDropdownOpen(false);
                      setMemoryDropdownOpen(false);
                      setModelDropdownOpen(false);
                      setToolDropdownOpen(false);
                      setThinkingDropdownOpen(false);
                      setMobileOverflowOpen((v) => !v);
                    }}
                    title="更多设置"
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      width: 28, height: 28, padding: 0,
                      background: mobileOverflowOpen ? "var(--bg-hover)" : "none",
                      border: "none",
                      borderRadius: 8,
                      color: mobileOverflowIconColor,
                      cursor: "pointer",
                      transition: "background 0.12s, color 0.12s",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.background = "var(--bg-hover)";
                      e.currentTarget.style.color = "var(--text)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = mobileOverflowOpen ? "var(--bg-hover)" : "none";
                      e.currentTarget.style.color = mobileOverflowOpen ? "var(--text)" : "var(--text-muted)";
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <circle cx="5" cy="12" r="1.5" />
                      <circle cx="12" cy="12" r="1.5" />
                      <circle cx="19" cy="12" r="1.5" />
                    </svg>
                  </button>
                  {mobileOverflowOpen && (
                    <div
                      style={{
                        ...mobileSheetStyle,
                        zIndex: 510,
                        padding: "6px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                      }}
                    >
                      <div style={{ padding: "4px 6px 2px", fontSize: 10, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>More</div>
                      <div style={{ fontSize: 11, color: "var(--text-dim)", padding: "0 6px 4px" }}>模型、推理、工具等设置已收进这里。</div>
                      <div style={{ display: "grid", gap: 4 }}>
                        {canSelectModel && (
                          <button
                            onClick={() => { setMobileOverflowOpen(false); setToolDropdownOpen(false); setThinkingDropdownOpen(false); setMemoryDropdownOpen(false); setModelDropdownOpen(true); setModelMenuPane("root"); }}
                            style={mobileCardButtonStyle}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Model</div>
                            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2, wordBreak: "break-word", lineHeight: 1.35 }}>{mobileModelSummary}</div>
                          </button>
                        )}
                        {canAdjustThinking && (
                          <button
                            onClick={() => { setMobileOverflowOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(false); setThinkingDropdownOpen(false); setModelDropdownOpen(true); setModelMenuPane("effort"); }}
                            style={mobileCardButtonStyle}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Thinking</div>
                            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{thinkingLabel}</div>
                          </button>
                        )}
                        {canAdjustTools && (
                          <button
                            onClick={() => { setMobileOverflowOpen(false); setModelDropdownOpen(false); setThinkingDropdownOpen(false); setMemoryDropdownOpen(false); setToolDropdownOpen(true); }}
                            style={mobileCardButtonStyle}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Tools</div>
                            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{mobileToolSummary}</div>
                          </button>
                        )}
                        {canAdjustMemory && (
                          <button
                            onClick={() => { setMobileOverflowOpen(false); setModelDropdownOpen(false); setToolDropdownOpen(false); setThinkingDropdownOpen(false); setMemoryDropdownOpen(true); }}
                            style={mobileCardButtonStyle}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Memory</div>
                            <div style={{ fontSize: 12, color: activeMemoryTools.length > 0 ? "var(--accent)" : "var(--text)", marginTop: 2 }}>{displayMemoryLabel}</div>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>


              </>
            )}
          </div>

          {/* spacer */}
          <div className="chat-input-toolbar-spacer" style={{ display: showMobileSecondaryMenu ? "none" : undefined, flex: isMobile ? "0 0 auto" : 1, width: isMobile ? 0 : undefined, height: isMobile ? 0 : undefined }} />

          {/* RIGHT: thinking + tools preset + sound (idle) | Stop + sound (streaming) */}
          <div className="chat-input-toolbar-right" style={{ flex: isMobile ? "0 0 auto" : "0 0 auto", width: isMobile ? "auto" : undefined, display: "flex", alignItems: "center", gap: isMobile ? 4 : 2, marginLeft: isMobile ? 0 : "auto", marginTop: 0 }}>
            {((!showMobileSecondaryMenu && !isStreaming) || (isMobile && toolDropdownOpen)) && canAdjustTools && (
              <div ref={toolDropdownRef} style={{ position: "relative" }}>
                {!showMobileSecondaryMenu && !isStreaming && (
                  <button
                    onClick={() => {
                      if (isStreaming) return;
                      setSlashDropdownOpen(false);
                      setMemoryDropdownOpen(false);
                      setModelDropdownOpen(false);
                      setThinkingDropdownOpen(false);
                      setMobileOverflowOpen(false);
                      setToolDropdownOpen((v) => !v);
                    }}
                    disabled={isStreaming}
                    title="切换工具预设"
                    style={{
                      display: "flex", alignItems: "center", gap: isMobile ? 3 : 5,
                      padding: mobileCompactButtonPadding,
                      height: mobileCompactButtonSize,
                      background: toolDropdownOpen ? "var(--bg-hover)" : "none",
                      border: "none",
                      borderRadius: isMobile ? 8 : 9,
                      color: (toolPreset ?? "full") === "workbench" ? "var(--accent)" : "var(--text-muted)",
                      cursor: isStreaming ? "not-allowed" : "pointer",
                      fontSize: isMobile ? 11 : 12,
                      opacity: isStreaming ? 0.5 : 1,
                      transition: "background 0.12s, color 0.12s",
                    }}
                    onMouseEnter={(e) => {
                      if (isStreaming) return;
                      e.currentTarget.style.background = "var(--bg-hover)";
                      e.currentTarget.style.color = (toolPreset ?? "full") === "workbench" ? "var(--accent)" : "var(--text)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = toolDropdownOpen ? "var(--bg-hover)" : "none";
                      e.currentTarget.style.color = (toolPreset ?? "full") === "workbench" ? "var(--accent)" : "var(--text-muted)";
                    }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
                    </svg>
                    <span style={mobileSecondaryLabelStyle}>{mobileToolSummary}</span>
                  </button>
                )}
                {toolDropdownOpen && (
                  <div style={{
                    ...(isMobile ? mobileSheetStyle : {
                      position: "absolute" as const, bottom: "calc(100% + 6px)", right: 0,
                      zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
                      borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                      minWidth: 120,
                    }),
                    overflow: "hidden",
                  }}>
                    {TOOL_PRESETS.map((lvl) => {
                      const preset = TOOL_PRESET_MAP[lvl];
                      const isActive = (toolPreset ?? "full") === preset;
                      const disabled = lvl === "agent" && subagentsReady === false;
                      const desc = disabled ? "需安装 pi-subagents" : TOOL_PRESET_DESC[lvl];
                      return (
                        <button
                          key={lvl}
                          onClick={() => {
                            if (disabled) return;
                            setToolDropdownOpen(false);
                            if (!isActive) onToolPresetChange(preset);
                          }}
                          disabled={disabled}
                          title={disabled ? "运行 pi install npm:pi-subagents 后再启用" : undefined}
                          style={{
                            display: "flex", alignItems: "center", gap: 8,
                            width: "100%", padding: "7px 12px",
                            background: isActive ? "var(--bg-selected)" : "none",
                            border: "none",
                            color: isActive ? "var(--text)" : "var(--text-muted)",
                            cursor: disabled ? "not-allowed" : "pointer", fontSize: isMobile ? 11 : 12, textAlign: "left",
                            fontWeight: isActive ? 600 : 400,
                            opacity: disabled ? 0.5 : 1,
                            whiteSpace: "nowrap",
                          }}
                          onMouseEnter={(e) => { if (!isActive && !disabled) e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
                        >
                          {isActive
                            ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                            : <span style={{ width: 10, flexShrink: 0 }} />}
                          <span style={{ flex: 1 }}>{lvl}</span>
                          <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{desc}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}


            {/* Model + effort selector — desktop (dsh-style single seat) */}
            {!isMobile && (canSelectModel || canAdjustThinking) && renderModelSeat()}

            {isStreaming && (
              <button
                onClick={onAbort}
                title="停止 Agent"
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  padding: "8px 14px",
                  height: mobileCompactButtonSize,
                  background: "rgba(239,68,68,0.08)",
                  border: "1px solid rgba(239,68,68,0.3)",
                  borderRadius: isMobile ? 8 : 9,
                  color: "#ef4444",
                  cursor: "pointer",
                  fontSize: isMobile ? 11 : 12, fontWeight: 600,
                  whiteSpace: "nowrap", letterSpacing: "-0.01em",
                  transition: "background 0.12s",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.16)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="currentColor" />
                </svg>
                Stop
              </button>
            )}




          </div>

        </div>
      </div>
    </div>
  );
});
