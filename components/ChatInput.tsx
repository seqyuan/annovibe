"use client";

import React, { useRef, useState, useCallback, useEffect, useImperativeHandle, forwardRef, KeyboardEvent } from "react";
import { MEMORY_TOOL_NAMES, type MemoryToolName, type ToolPreset } from "@/lib/tool-presets";
import { browsePromptHistoryBackward, browsePromptHistoryForward, isBrowsingPromptHistory, resetPromptHistoryBrowse } from "@/lib/composer-input-history";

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
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  cornerBadge?: React.ReactNode;
  planMode?: boolean;
  onPlanModeChange?: (mode: boolean) => void;
  promptHistory?: string[];
  sessionHistoryKey?: string | null;
  activeFilePath?: string | null;
  onDismissFileContext?: () => void;
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (text: string) => void;
  addImages: (files: File[]) => void;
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
  kind: "native" | "shortcut";
}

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
  onSend, onAbort, onSteer, onFollowUp, isStreaming, model, modelNames, modelList, onModelChange,
  onCompact, onAbortCompaction, isCompacting, compactError, compactInfo, toolPreset, sessionKind, onToolPresetChange,
  memoryTools, onMemoryToolsChange,
  thinkingLevel, onThinkingLevelChange, availableThinkingLevels, thinkingLevelMap,
  retryInfo,
  soundEnabled, onSoundToggle,
  planMode, onPlanModeChange,
  cornerBadge,
  promptHistory,
  sessionHistoryKey,
  activeFilePath,
  onDismissFileContext,
}: Props, ref) {
  const [value, setValue] = useState("");
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [modelDropdownRect, setModelDropdownRect] = useState<{ top: number; left: number; width: number } | null>(null);
  const [slashDropdownOpen, setSlashDropdownOpen] = useState(false);
  const [memoryDropdownOpen, setMemoryDropdownOpen] = useState(false);
  const [toolDropdownOpen, setToolDropdownOpen] = useState(false);
  const [thinkingDropdownOpen, setThinkingDropdownOpen] = useState(false);
  const [mobileOverflowOpen, setMobileOverflowOpen] = useState(false);
  const [subagentsReady, setSubagentsReady] = useState<boolean | null>(null);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  const [attachedDocs, setAttachedDocs] = useState<AttachedDocument[]>([]);
  const isMobile = useIsMobile();
  const mobileSecondaryLabelStyle = isMobile ? { display: "none" as const } : undefined;
  const mobileCompactButtonSize = isMobile ? 28 : 32;
  const mobileCompactButtonPadding = isMobile ? "6px 8px" : "8px 12px";
  const mobileCompactMenuMinWidth = isMobile ? 160 : 180;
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
    addImages(files: File[]) {
      processImageFiles(files);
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

  const currentName = model
    ? (modelOptions.find((o) => o.modelId === model.modelId && o.provider === model.provider)?.name ?? model.modelId)
    : modelOptions.length > 0 ? modelOptions[0].name : null;

  const currentModelOption = model
    ? modelOptions.find((o) => o.modelId === model.modelId && o.provider === model.provider)
    : modelOptions[0];
  const currentModelSupportsImages = currentModelOption?.input?.includes("image") ?? true;
  const imageUnsupported = attachedImages.length > 0 && currentModelOption?.input !== undefined && !currentModelSupportsImages;
  const hasSendContent = !!value.trim() || attachedImages.length > 0 || attachedDocs.length > 0;
  const canSend = hasSendContent && !imageUnsupported;
  const slashMenuItems = onCompact ? SLASH_MENU_ITEMS : SLASH_MENU_ITEMS.filter((item) => item.command !== "/compact");
  const nativeSlashItems = slashMenuItems.filter((item) => item.kind === "native");
  const shortcutSlashItems = slashMenuItems.filter((item) => item.kind === "shortcut");
  const activeMemoryTools = memoryTools ?? [];
  const displayMemoryLabel = activeMemoryTools.length > 0 ? `${activeMemoryTools.length} enabled` : "off";
  const canSelectModel = modelOptions.length > 0 && !!currentName && !!onModelChange;
  const canAdjustThinking = !!onThinkingLevelChange;
  const isWorkbenchSession = sessionKind === "workbench";
  const canAdjustTools = !!onToolPresetChange && !isWorkbenchSession;
  const canAdjustMemory = !!onMemoryToolsChange;
  const mobileModelSummary = currentName ?? "Default";
  const mobileThinkingSummary = (() => {
    const lvl = thinkingLevel ?? "auto";
    if (lvl === "auto" || !thinkingLevelMap) return lvl;
    const mapped = thinkingLevelMap[lvl];
    return mapped != null ? mapped : lvl;
  })();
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
    if (msg === "/compact" && !attachedImages.length && !attachedDocs.length && onCompact) {
      if (isCompacting) {
        onAbortCompaction?.();
      } else {
        onCompact();
      }
      setValue("");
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
    clearAttachments();
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [value, attachedImages, attachedDocs, currentModelSupportsImages, isStreaming, onSend, clearAttachments, onCompact, onAbortCompaction, isCompacting]);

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
    clearAttachments();
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }, [value, attachedImages, attachedDocs, currentModelSupportsImages, onSteer, onFollowUp, clearAttachments]);

  const resolvedPromptHistory = promptHistory ?? [];
  const resolvedSessionHistoryKey = sessionHistoryKey ?? null;

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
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
    [isStreaming, onSteer, onFollowUp, sendQueued, handleSend, resolvedPromptHistory, resolvedSessionHistoryKey]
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
    if (!modelDropdownOpen && !slashDropdownOpen && !memoryDropdownOpen && !toolDropdownOpen && !thinkingDropdownOpen && !mobileOverflowOpen) return;

    const handler = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;

      const insideModelTrigger = !!dropdownRef.current?.contains(target);
      const insideModelPanel = !!modelDropdownPanelRef.current?.contains(target);
      if (!insideModelTrigger && !insideModelPanel) setModelDropdownOpen(false);

      if (!slashDropdownRef.current?.contains(target)) setSlashDropdownOpen(false);
      if (!memoryDropdownRef.current?.contains(target)) setMemoryDropdownOpen(false);
      if (!toolDropdownRef.current?.contains(target)) setToolDropdownOpen(false);
      if (!thinkingDropdownRef.current?.contains(target)) setThinkingDropdownOpen(false);
      if (!mobileOverflowRef.current?.contains(target)) setMobileOverflowOpen(false);
    };

    document.addEventListener("pointerdown", handler, true);
    return () => {
      document.removeEventListener("pointerdown", handler, true);
    };
  }, [modelDropdownOpen, slashDropdownOpen, memoryDropdownOpen, toolDropdownOpen, thinkingDropdownOpen, mobileOverflowOpen]);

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
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onInput={handleInput}
            onPaste={handlePaste}
            placeholder={
              isStreaming && (onSteer || onFollowUp)
                ? "Steer 立即注入 / Follow-up 排队…"
                : isStreaming ? "Agent is running…"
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
                  setThinkingDropdownOpen(false);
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
                    setThinkingDropdownOpen(false);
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
            {/* Model selector — visible always, disabled during streaming */}
            {canSelectModel && (
                <div ref={dropdownRef} style={{ position: "relative", flex: isMobile ? "1 1 160px" : undefined, minWidth: 0 }}>
                  <button
                    onClick={(e) => {
                      if (!isMobile) {
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setModelDropdownRect({ top: rect.top, left: rect.left, width: rect.width });
                      }
                      setSlashDropdownOpen(false);
                      setMemoryDropdownOpen(false);
                      setToolDropdownOpen(false);
                      setThinkingDropdownOpen(false);
                      setMobileOverflowOpen(false);
                      setModelDropdownOpen((v) => !v);
                    }}
                    disabled={isStreaming}
                    style={{
                      display: "flex", alignItems: "center", gap: 6,
                      padding: mobileCompactButtonPadding,
                      height: mobileCompactButtonSize,
                      width: isMobile ? "100%" : undefined,
                      maxWidth: isMobile ? "100%" : 220, overflow: "hidden",
                      background: modelDropdownOpen ? "var(--bg-hover)" : "none",
                      border: "none",
                      borderRadius: isMobile ? 8 : 9,
                      color: "var(--text-muted)",
                      cursor: isStreaming ? "not-allowed" : "pointer",
                      fontSize: isMobile ? 11 : 12,
                      opacity: isStreaming ? 0.5 : 1,
                      transition: "background 0.12s, color 0.12s",
                    }}
                    onMouseEnter={(e) => {
                      if (isStreaming) return;
                      e.currentTarget.style.background = "var(--bg-hover)";
                      e.currentTarget.style.color = "var(--text)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = modelDropdownOpen ? "var(--bg-hover)" : "none";
                      e.currentTarget.style.color = "var(--text-muted)";
                    }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="4" y="4" width="16" height="16" rx="2" />
                      <rect x="9" y="9" width="6" height="6" />
                      <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
                      <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
                      <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
                      <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
                    </svg>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{currentName}</span>
                  </button>
                  {modelDropdownOpen && (isMobile ? (
                    <div
                      ref={modelDropdownPanelRef}
                      style={{
                        ...mobileSheetStyle,
                        display: "flex",
                        flexDirection: "column",
                      }}
                    >
                      <div
                        style={{
                          padding: "8px 12px 6px",
                          borderBottom: "1px solid var(--border)",
                          background: "var(--bg-panel)",
                        }}
                      >
                        <div style={{ fontSize: 10, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.07em" }}>Models</div>
                        <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{currentName}</div>
                      </div>
                      <div style={{ overflowY: "auto" }}>
                        {modelsByProvider.map((group, gi) => (
                          <div key={group.provider}>
                            {(modelsByProvider.length > 1) && (
                              <div style={{
                                padding: "6px 12px 4px",
                                fontSize: 10, fontWeight: 600, color: "var(--text-dim)",
                                textTransform: "uppercase", letterSpacing: "0.07em",
                                borderTop: gi > 0 ? "1px solid var(--border)" : "none",
                              }}>
                                {group.provider}
                              </div>
                            )}
                            {group.options.map((opt) => {
                              const isActive = opt.modelId === model?.modelId && opt.provider === model?.provider;
                              return (
                                <button
                                  key={`${opt.provider}:${opt.modelId}`}
                                  onClick={() => { setModelDropdownOpen(false); if (!isActive) onModelChange(opt.provider, opt.modelId); }}
                                  style={{
                                    display: "flex", alignItems: "center", gap: 8,
                                    width: "100%", padding: "10px 12px",
                                    background: isActive ? "var(--bg-selected)" : "none",
                                    border: "none",
                                    color: isActive ? "var(--text)" : "var(--text-muted)",
                                    cursor: "pointer", fontSize: 12, textAlign: "left",
                                    fontWeight: isActive ? 600 : 400,
                                  }}
                                  onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = "var(--bg-hover)"; }}
                                  onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
                                >
                                  {isActive
                                    ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                                    : <span style={{ width: 10, flexShrink: 0 }} />}
                                  <span style={{ flex: 1, minWidth: 0, whiteSpace: "normal", lineHeight: 1.35 }}>{opt.name}</span>
                                  {opt.input?.includes("image") && (
                                    <span style={{ fontSize: 10, color: "var(--accent)", fontFamily: "var(--font-mono)", marginLeft: 8 }}>
                                      image
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : modelDropdownRect && (() => {
                    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
                    const bottom = viewportHeight - modelDropdownRect.top + 6;
                    const maxH = Math.max(120, Math.min(modelDropdownRect.top - 8, viewportHeight * 0.6));
                    return (
                    <div ref={modelDropdownPanelRef} style={{
                      position: "fixed",
                      bottom, left: modelDropdownRect.left,
                      zIndex: 500, background: "var(--bg)", border: "1px solid var(--border)",
                      borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                      overflow: "hidden", width: "max-content", minWidth: modelDropdownRect.width, maxHeight: maxH, overflowY: "auto",
                    }}>
                      {modelsByProvider.map((group, gi) => (
                        <div key={group.provider}>
                          {(modelsByProvider.length > 1) && (
                            <div style={{
                              padding: "6px 12px 4px",
                              fontSize: 10, fontWeight: 600, color: "var(--text-dim)",
                              textTransform: "uppercase", letterSpacing: "0.07em",
                              borderTop: gi > 0 ? "1px solid var(--border)" : "none",
                            }}>
                              {group.provider}
                            </div>
                          )}
                          {group.options.map((opt) => {
                            const isActive = opt.modelId === model?.modelId && opt.provider === model?.provider;
                            return (
                              <button
                                key={`${opt.provider}:${opt.modelId}`}
                                onClick={() => { setModelDropdownOpen(false); if (!isActive) onModelChange(opt.provider, opt.modelId); }}
                                style={{
                                  display: "flex", alignItems: "center", gap: 8,
                                  width: "100%", padding: "7px 12px",
                                  background: isActive ? "var(--bg-selected)" : "none",
                                  border: "none",
                                  color: isActive ? "var(--text)" : "var(--text-muted)",
                                  cursor: "pointer", fontSize: 12, textAlign: "left",
                                  fontWeight: isActive ? 600 : 400,
                                  whiteSpace: "nowrap",
                                }}
                                onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = "var(--bg-hover)"; }}
                                onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
                              >
                                {isActive
                                  ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                                  : <span style={{ width: 10, flexShrink: 0 }} />}
                                <span style={{ flex: 1, minWidth: 0 }}>{opt.name}</span>
                                {opt.input?.includes("image") && (
                                  <span style={{ fontSize: 10, color: "var(--accent)", fontFamily: "var(--font-mono)", marginLeft: 12 }}>
                                    image
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                    );
                  })())}
                </div>
            )}

            {/* Mobile: three dots + sound after model selector */}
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
                            onClick={() => { setMobileOverflowOpen(false); setThinkingDropdownOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(false); setModelDropdownOpen(true); }}
                            style={mobileCardButtonStyle}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Model</div>
                            <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2, wordBreak: "break-word", lineHeight: 1.35 }}>{mobileModelSummary}</div>
                          </button>
                        )}
                        {(canAdjustThinking || canAdjustTools) && (
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                            {canAdjustThinking && (
                              <button
                                onClick={() => { setMobileOverflowOpen(false); setModelDropdownOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(false); setThinkingDropdownOpen(true); }}
                                style={mobileCardButtonStyle}
                              >
                                <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Thinking</div>
                                <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{mobileThinkingSummary}</div>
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
                          </div>
                        )}
                        {canAdjustMemory && (
                          <button
                            onClick={() => { setMobileOverflowOpen(false); setModelDropdownOpen(false); setThinkingDropdownOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(true); }}
                            style={mobileCardButtonStyle}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Memory</div>
                            <div style={{ fontSize: 12, color: activeMemoryTools.length > 0 ? "var(--accent)" : "var(--text)", marginTop: 2 }}>{displayMemoryLabel}</div>
                          </button>
                        )}
                        {onPlanModeChange !== undefined && (
                          <button
                            onClick={() => { setMobileOverflowOpen(false); onPlanModeChange(!planMode); }}
                            style={{
                              ...mobileCardButtonStyle,
                              border: planMode ? "1px solid rgba(59,130,246,0.24)" : "none",
                              background: planMode ? "rgba(59,130,246,0.06)" : "none",
                            }}
                          >
                            <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Mode</div>
                            <div style={{ fontSize: 12, color: planMode ? "#3b82f6" : "var(--text)", marginTop: 2 }}>{planMode ? "Plan（只读规划）" : "Code（可执行）"}</div>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <button
                  onClick={onSoundToggle}
                  title={soundEnabled ? "关闭完成提示音" : "开启完成提示音"}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 28, height: 28, padding: 0,
                    background: "none",
                    border: "none",
                    borderRadius: 8,
                    color: soundEnabled ? "var(--text-muted)" : "var(--text-dim)",
                    cursor: "pointer",
                    opacity: soundEnabled ? 1 : 0.55,
                    transition: "background 0.12s, color 0.12s, opacity 0.12s",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.color = "var(--text)";
                    e.currentTarget.style.opacity = "1";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "none";
                    e.currentTarget.style.color = soundEnabled ? "var(--text-muted)" : "var(--text-dim)";
                    e.currentTarget.style.opacity = soundEnabled ? "1" : "0.55";
                  }}
                >
                  {soundEnabled ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                    </svg>
                  ) : (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                      <line x1="23" y1="9" x2="17" y2="15" />
                      <line x1="17" y1="9" x2="23" y2="15" />
                    </svg>
                  )}
                </button>
              </>
            )}
          </div>

          {/* spacer */}
          <div className="chat-input-toolbar-spacer" style={{ display: showMobileSecondaryMenu ? "none" : undefined, flex: isMobile ? "0 0 auto" : 1, width: isMobile ? 0 : undefined, height: isMobile ? 0 : undefined }} />

          {/* RIGHT: thinking + tools preset + sound (idle) | Stop + sound (streaming) */}
          <div className="chat-input-toolbar-right" style={{ flex: isMobile ? "0 0 auto" : "0 0 auto", width: isMobile ? "auto" : undefined, display: "flex", alignItems: "center", gap: isMobile ? 4 : 2, marginLeft: isMobile ? 0 : "auto", marginTop: 0 }}>
            {/* Three dots — hidden on mobile (moved up to first row) */}
            {showMobileSecondaryMenu && !isMobile && (
              <div ref={mobileOverflowRef} style={{ position: "relative" }}>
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
                          onClick={() => { setMobileOverflowOpen(false); setThinkingDropdownOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(false); setModelDropdownOpen(true); }}
                          style={mobileCardButtonStyle}
                        >
                          <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Model</div>
                          <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2, wordBreak: "break-word", lineHeight: 1.35 }}>{mobileModelSummary}</div>
                        </button>
                      )}
                      {(canAdjustThinking || canAdjustTools) && (
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                          {canAdjustThinking && (
                            <button
                              onClick={() => { setMobileOverflowOpen(false); setModelDropdownOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(false); setThinkingDropdownOpen(true); }}
                              style={mobileCardButtonStyle}
                            >
                              <div style={{ fontSize: "10px", color: "var(--text-dim)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Thinking</div>
                              <div style={{ fontSize: 12, color: "var(--text)", marginTop: 2 }}>{mobileThinkingSummary}</div>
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
                        </div>
                      )}
                      {canAdjustMemory && (
                        <button
                          onClick={() => { setMobileOverflowOpen(false); setModelDropdownOpen(false); setThinkingDropdownOpen(false); setToolDropdownOpen(false); setMemoryDropdownOpen(true); }}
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
            )}

            {((!showMobileSecondaryMenu && !isStreaming) || (isMobile && thinkingDropdownOpen)) && onThinkingLevelChange && (
              <div ref={thinkingDropdownRef} style={{ position: "relative" }}>
                {!showMobileSecondaryMenu && !isStreaming && (
                  <button
                    onClick={() => {
                      if (isStreaming) return;
                      setSlashDropdownOpen(false);
                      setMemoryDropdownOpen(false);
                      setModelDropdownOpen(false);
                      setToolDropdownOpen(false);
                      setMobileOverflowOpen(false);
                      setThinkingDropdownOpen((v) => !v);
                    }}
                    disabled={isStreaming}
                    title="切换推理强度"
                    style={{
                      display: "flex", alignItems: "center", gap: isMobile ? 3 : 5,
                      padding: mobileCompactButtonPadding,
                      height: mobileCompactButtonSize,
                      background: thinkingDropdownOpen ? "var(--bg-hover)" : "none",
                      border: "none",
                      borderRadius: isMobile ? 8 : 9,
                      color: "var(--text-muted)",
                      cursor: isStreaming ? "not-allowed" : "pointer",
                      fontSize: isMobile ? 11 : 12,
                      opacity: isStreaming ? 0.5 : 1,
                      transition: "background 0.12s, color 0.12s",
                    }}
                    onMouseEnter={(e) => {
                      if (isStreaming) return;
                      e.currentTarget.style.background = "var(--bg-hover)";
                      e.currentTarget.style.color = "var(--text)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = thinkingDropdownOpen ? "var(--bg-hover)" : "none";
                      e.currentTarget.style.color = "var(--text-muted)";
                    }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 1.7.78 3.21 2 4.21V14a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.29c1.22-1 2-2.51 2-4.21A5.5 5.5 0 0 0 9.5 2z" />
                      <line x1="7" y1="18" x2="12" y2="18" />
                      <line x1="8" y1="21" x2="11" y2="21" />
                    </svg>
                    <span style={mobileSecondaryLabelStyle}>{(() => {
                      const lvl = thinkingLevel ?? "auto";
                      if (lvl === "auto" || !thinkingLevelMap) return lvl;
                      const mapped = thinkingLevelMap[lvl];
                      return mapped != null ? mapped : lvl;
                    })()}</span>
                  </button>
                )}
                {thinkingDropdownOpen && (
                  <div style={{
                    ...(isMobile ? mobileSheetStyle : {
                      position: "absolute" as const, bottom: "calc(100% + 6px)", right: 0,
                      zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
                      borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                      minWidth: mobileCompactMenuMinWidth,
                    }),
                    overflow: "hidden",
                  }}>
                    {THINKING_LEVELS.filter((lvl) => {
                      if (!availableThinkingLevels) return true;
                      if (lvl === "auto") return true;
                      return availableThinkingLevels.includes(lvl);
                    }).map((lvl) => {
                      const isActive = (thinkingLevel ?? "auto") === lvl;
                      const desc = THINKING_LEVEL_DESC[lvl];
                      const mappedVal = (lvl !== "auto" && thinkingLevelMap) ? thinkingLevelMap[lvl] : undefined;
                      const displayLabel = (mappedVal != null && mappedVal !== lvl) ? mappedVal : lvl;
                      const showOriginal = mappedVal != null && mappedVal !== lvl;
                      return (
                        <button
                          key={lvl}
                          onClick={() => { setThinkingDropdownOpen(false); if (!isActive) onThinkingLevelChange(lvl); }}
                          style={{
                            display: "flex", alignItems: "center", gap: 8,
                            width: "100%", padding: "7px 12px",
                            background: isActive ? "var(--bg-selected)" : "none",
                            border: "none",
                            color: isActive ? "var(--text)" : "var(--text-muted)",
                            cursor: "pointer", fontSize: isMobile ? 11 : 12, textAlign: "left",
                            fontWeight: isActive ? 600 : 400,
                            whiteSpace: "nowrap",
                          }}
                          onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
                        >
                          {isActive
                            ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                            : <span style={{ width: 10, flexShrink: 0 }} />}
                          <span style={{ flex: 1 }}>
                            {displayLabel}
                            {showOriginal && <span style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginLeft: 5 }}>({lvl})</span>}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{desc}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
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

            {/* Plan Mode Toggle */}
            {!showMobileSecondaryMenu && onPlanModeChange !== undefined && (
              <button
                onClick={() => {
                  if (isStreaming) return;
                  onPlanModeChange(!planMode);
                }}
                disabled={isStreaming}
                title={planMode ? "切换到 Code 模式（可执行代码）" : "切换到 Plan 模式（只读规划）"}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  padding: mobileCompactButtonPadding,
                  height: mobileCompactButtonSize,
                  background: planMode ? "rgba(59,130,246,0.08)" : "none",
                  border: planMode ? "1px solid rgba(59,130,246,0.24)" : "none",
                  borderRadius: isMobile ? 8 : 9,
                  color: planMode ? "#3b82f6" : "var(--text-muted)",
                  cursor: isStreaming ? "not-allowed" : "pointer",
                  fontSize: isMobile ? 11 : 12,
                  opacity: isStreaming ? 0.5 : 1,
                  transition: "background 0.12s, color 0.12s, border-color 0.12s",
                }}
                onMouseEnter={(e) => {
                  if (isStreaming) return;
                  e.currentTarget.style.background = planMode ? "rgba(59,130,246,0.14)" : "var(--bg-hover)";
                  e.currentTarget.style.color = planMode ? "#3b82f6" : "var(--text)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = planMode ? "rgba(59,130,246,0.08)" : "none";
                  e.currentTarget.style.color = planMode ? "#3b82f6" : "var(--text-muted)";
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
                <span style={mobileSecondaryLabelStyle}>{planMode ? "Plan" : "Code"}</span>
              </button>
            )}

            {/* Sound toggle — hidden on mobile (moved up to first row) */}
            {!isMobile && onSoundToggle !== undefined && (
              <button
                onClick={onSoundToggle}
                title={soundEnabled ? "关闭完成提示音" : "开启完成提示音"}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: isMobile ? 28 : 32, height: isMobile ? 28 : 32, padding: 0,
                  background: "none",
                  border: "none",
                  borderRadius: isMobile ? 8 : 9,
                  color: soundEnabled ? "var(--text-muted)" : "var(--text-dim)",
                  cursor: "pointer",
                  opacity: soundEnabled ? 1 : 0.55,
                  transition: "background 0.12s, color 0.12s, opacity 0.12s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text)";
                  e.currentTarget.style.opacity = "1";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "none";
                  e.currentTarget.style.color = soundEnabled ? "var(--text-muted)" : "var(--text-dim)";
                  e.currentTarget.style.opacity = soundEnabled ? "1" : "0.55";
                }}
              >
                {soundEnabled ? (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                )}
              </button>
            )}
          </div>

        </div>
      </div>
    </div>
  );
});
