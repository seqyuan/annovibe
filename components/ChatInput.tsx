"use client";

import { RetryBanner } from "./RetryBanner";
import React, { useRef, useState, useCallback, useEffect, useImperativeHandle, useMemo, forwardRef, KeyboardEvent } from "react";
import { MEMORY_TOOL_NAMES, type MemoryToolName, type ToolPreset } from "@/lib/tool-presets";
import { browsePromptHistoryBackward, browsePromptHistoryForward, isBrowsingPromptHistory, resetPromptHistoryBrowse } from "@/lib/composer-input-history";
import { clearDraft, getDraft, setDraft } from "@/lib/draft-store";
import type { SlashCommandInfo } from "@/lib/types";
import { ContextRing } from "./ContextRing";
import type { ContextUsageLike } from "./ContextBreakdown";
import { ComposerModelMenu } from "@/components/ComposerModelMenu";
import type { ComposerThinkingLevel } from "@/lib/thinking-levels";
import type { ModelEntry } from "@/lib/models-types";
import { ComposerOverflowMenu } from "@/components/ComposerOverflowMenu";
import { filterSlashSection } from "@/lib/slash-menu-filter";
import { buildPromptWithSkill, isSkillCommand, type ComposerSkill } from "@/lib/composer-skills";
import {
  extractAtQuery,
  filterFileEntries,
  formatAtCompletion,
  type AtQueryMatch,
  type FileIndexEntry,
} from "@/lib/file-fuzzy";
import { needsJpegFallback, planImageDownscale } from "@/lib/image-downscale";

export interface AttachedImage {
  data: string;   // base64, no prefix
  mimeType: string;
  previewUrl: string; // object URL for display
  /**
   * 这张图不再是用户选的原文件：粘贴时为了不超 10MB 上传上限而重编码过（见
   * `lib/image-downscale.ts`）。纯 UI 标记，**不进线上格式** —— 发给 `/api/agent` 的
   * image block 仍然只有 `data` / `mimeType`。
   */
  compressed?: boolean;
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
  reasoning?: boolean;
  contextWindow?: number;
}

interface Props {
  onSend: (message: string, images?: AttachedImage[], documents?: AttachedDocument[], skill?: ComposerSkill) => void;
  onAbort: () => void;
  onSteer?: (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => void;
  onFollowUp?: (message: string, images?: AttachedImage[], documents?: AttachedDocument[]) => void;
  onBash?: (command: string, excludeFromContext: boolean) => void;
  bashRunning?: boolean;
  isStreaming: boolean;
  model?: { provider: string; modelId: string } | null;
  modelNames?: Record<string, string>;
  modelList?: ModelEntry[];
  onModelChange?: (provider: string, modelId: string) => void;
  onCompact?: () => void;
  onAbortCompaction?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
  compactInfo?: string | null;
  compactRetry?: { attempt: number; maxAttempts: number; errorMessage?: string; actionHint?: string } | null;
  /** 上下文用量（pi get_state）——驱动 composer 上下文圆环。 */
  contextUsage?: ContextUsageLike | null;
  /** 会话 token 消耗，圆环面板「会话消耗」节。 */
  sessionStats?: { tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }; summary?: { input: number; output: number; cacheRead: number; cacheWrite: number } | null } | null;
  /** 当前系统提示原文，圆环面板分桶粗估用。 */
  systemPrompt?: string | null;
  /** 模型声明的窗口（不是生效后的），圆环面板「上下文预算」节用。 */
  modelContextWindow?: number | null;
  /** 当前会话预算覆盖；null = 跟随模型。 */
  contextBudget?: number | null;
  onContextBudgetChange?: (budget: number | null) => void;
  toolPreset?: ToolPreset;
  onToolPresetChange?: (preset: ToolPreset) => void;
  memoryTools?: MemoryToolName[];
  onMemoryToolsChange?: (tools: MemoryToolName[]) => void;
  thinkingLevel?: ComposerThinkingLevel;
  onThinkingLevelChange?: (level: ComposerThinkingLevel) => void;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  /** 模型目录级失败文案（服务端固定文案或本地请求失败），非空即渲染 banner。 */
  modelError?: string | null;
  /** `enabledModels` 解析告警，例如某个 pattern 没匹配到任何模型。 */
  modelScopeWarnings?: string[];
  /** 重试拉取 /api/models。 */
  onReloadModels?: () => void;
  /** 切模型失败的具体原因（与 agentError 分开，避免被运行期错误覆盖）。 */
  modelActionError?: string | null;
  /** 持久化动作的成功提示（「已设为默认模型」），2s 后自动消失。 */
  modelActionNotice?: string | null;
  /** 「设为新会话默认模型」；不传则不渲染菜单里那一行。 */
  onSetModelAsDefault?: (provider: string, modelId: string) => void;
  /** 「记住该模型的推理强度」；不传则不渲染菜单里那一行。 */
  onRememberThinking?: (level: ComposerThinkingLevel) => void;
  /** 「去配置模型」：打开「设置 › 模型」。 */
  onOpenModelsSettings?: () => void;
  /** 打开「模型可见性」对话框（P4b）。 */
  onOpenModelVisibility?: () => void;
  onDismissModelActionError?: () => void;
  retryInfo?: { attempt: number; maxAttempts: number; errorMessage?: string; actionHint?: string; errorDetail?: string } | null;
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
  addBase64Images: (images: Array<{ data: string; mimeType: string; compressed?: boolean }>) => void;
  addFiles: (files: File[]) => void;
  restoreSkill: (skill: ComposerSkill) => void;
}

const TOOL_PRESETS = ["off", "default", "full", "agent"] as const;
const TOOL_PRESET_MAP: Record<typeof TOOL_PRESETS[number], ToolPreset> = { off: "none", default: "default", full: "full", agent: "agent" };
// `off` 的说明必须与行为一致：它只关掉**动手的**内置工具（read/bash/edit/write/…）。
// 项目记忆（`retain`/`recall`/`reflect`）与定时任务提案（`automation_create`，产物恒为 `paused`、
// 要人点一下才跑）是**人给的常驻能力**，不在这一档的射程内。写成"无工具"就是 UI 在说谎 ——
// 见 `docs/tech-debt.md` §29（裁决：改文案，不改行为）。`lib/tool-presets.test.mjs` 有一条
// 静态断言读这个字符串，防止它退回去。
const TOOL_PRESET_DESC: Record<typeof TOOL_PRESETS[number], string> = {
  off: "无内置工具（记忆与任务提案仍可用）",
  default: "4 项内置工具",
  full: "全部内置工具",
  agent: "High + 子代理",
};

const MEMORY_TOOL_META: Record<MemoryToolName, { label: string; description: string }> = {
  retain: { label: "retain", description: "保存稳定事实或决策到项目记忆" },
  recall: { label: "recall", description: "检索项目记忆中的相关上下文" },
  reflect: { label: "reflect", description: "基于已存记忆做综合回应" },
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

/** 缩完 PNG 仍太大时退 JPEG 的画质（`canvas.toBlob` 的 quality）。 */
const JPEG_FALLBACK_QUALITY = 0.85;

interface DownscaledImage {
  blob: Blob;
  mimeType: string;
}

/**
 * 在 base64 之前把超大图缩掉。
 *
 * 为什么要这么早：`/api/images/upload` 单图上限 10MB，而 base64 化就已经是文件体积的
 * 1.33 倍（一张 8MB 截图 = 11MB 的 JS 字符串）。等发送时被 413 拒掉，用户已经打完字了。
 * 判断哪些图要缩是 `lib/image-downscale.ts` 的纯函数（有单测），这里只做像素操作。
 *
 * 返回 `null` = 用原文件。**任何失败都走这条路并只 warn 一行**：缩图是为了省带宽，
 * 不该变成「这张图粘不上」的理由。
 */
async function downscaleImageFile(file: File): Promise<DownscaledImage | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (error) {
    // SVG 在多数浏览器里 createImageBitmap 直接抛，OOM 也落这里。
    console.warn("[composer] 图片无法解码，按原文件附图", error);
    return null;
  }
  try {
    const plan = planImageDownscale({ bytes: file.size, width: bitmap.width, height: bitmap.height });
    if (plan.action === "keep") return null;
    // 只缩不放：体积超限但像素本来就不大的图按 1:1 重编码（换编码本身就能变小）。
    const scale = Math.min(1, plan.maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // 先试 PNG：截图与带透明的图必须保住 alpha。
    const png = await canvasToBlob(canvas, "image/png");
    if (!png) return null;
    if (!needsJpegFallback(png.size)) return { blob: png, mimeType: "image/png" };
    // PNG 缩完还是太大才退 JPEG：这一步**真的丢东西** —— alpha 通道（透明处被底色吃掉）
    // 与画质。所以附件 chip 上要显示「已压缩」，不能静默降质。
    const jpeg = await canvasToBlob(canvas, "image/jpeg", JPEG_FALLBACK_QUALITY);
    return jpeg ? { blob: jpeg, mimeType: "image/jpeg" } : { blob: png, mimeType: "image/png" };
  } catch (error) {
    console.warn("[composer] 图片降采样失败，按原文件附图", error);
    return null;
  } finally {
    bitmap.close();
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));
}

/** FileReader 读 base64（去掉 `data:` 前缀）。读失败 reject，与改动前同一行为。 */
function readImageBase64(source: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(source);
  });
}

/** 一张待附图：超大的先缩，缩成功就标 `compressed`（缩略图也用缩后的 blob，所见即所发）。 */
async function prepareAttachedImage(file: File): Promise<AttachedImage> {
  const downscaled = await downscaleImageFile(file);
  const source: Blob = downscaled?.blob ?? file;
  return {
    data: await readImageBase64(source),
    mimeType: downscaled?.mimeType ?? file.type,
    previewUrl: URL.createObjectURL(source),
    ...(downscaled ? { compressed: true } : {}),
  };
}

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
  const XLSX = await import("@e965/xlsx");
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
  onCompact, onAbortCompaction, isCompacting, compactError, compactInfo, compactRetry, contextUsage, sessionStats, systemPrompt, modelContextWindow, contextBudget, onContextBudgetChange, toolPreset, onToolPresetChange,
  memoryTools, onMemoryToolsChange,
  thinkingLevel, onThinkingLevelChange, availableThinkingLevels, thinkingLevelMap,
  modelError, modelScopeWarnings, onReloadModels,
  modelActionError, modelActionNotice, onSetModelAsDefault, onRememberThinking, onOpenModelsSettings, onOpenModelVisibility, onDismissModelActionError,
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
  const [modelMenuPane, setModelMenuPane] = useState<"root" | "model">("root");
  const [modelDropdownRect, setModelDropdownRect] = useState<{ top: number; left: number; width: number } | null>(null);
  const [slashDropdownOpen, setSlashDropdownOpen] = useState(false);
  /** -1 = nothing highlighted yet (the menu opens by click; arrows start the walk). */
  const [slashActiveIndex, setSlashActiveIndex] = useState(-1);
  /** Type-to-filter text for the slash menu. Empty means "show everything". */
  const [slashQuery, setSlashQuery] = useState("");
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
  // `/skill:x` picked from the slash menu — at most one, because pi expands only the
  // first command of a prompt (`/skill:a /skill:b` makes `b` a literal argument).
  // Kept out of the draft store (like the attachments): on reload the user re-picks it
  // instead of silently re-sending it.
  const [attachedSkill, setAttachedSkill] = useState<ComposerSkill | null>(null);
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
  // composer 上方提示条的公共形状；颜色分 error / warn 两套。
  const modelBannerBaseStyle: React.CSSProperties = {
    marginBottom: isMobile ? 6 : 8,
    padding: isMobile ? "4px 8px" : "5px 10px",
    borderRadius: 6,
    fontSize: isMobile ? 11 : 12,
    display: "flex",
    alignItems: "center",
    gap: 8,
  };
  const modelBannerErrorStyle: React.CSSProperties = {
    ...modelBannerBaseStyle,
    background: "rgba(239,68,68,0.08)",
    border: "1px solid rgba(239,68,68,0.25)",
    color: "#ef4444",
  };
  const modelBannerWarnStyle: React.CSSProperties = {
    ...modelBannerBaseStyle,
    background: "rgba(234,179,8,0.08)",
    border: "1px solid rgba(234,179,8,0.25)",
    color: "rgba(180,130,0,0.9)",
  };
  // 成功提示：低调的 pass 色，不抢眼（失败才用红色 alert）。
  const modelBannerNoticeStyle: React.CSSProperties = {
    ...modelBannerBaseStyle,
    background: "color-mix(in srgb, var(--accent) 8%, transparent)",
    border: "1px solid color-mix(in srgb, var(--accent) 25%, transparent)",
    color: "var(--text-muted)",
  };
  const modelBannerButtonStyle: React.CSSProperties = {
    flexShrink: 0, padding: "1px 8px", borderRadius: 6, border: "1px solid currentColor",
    background: "transparent", color: "inherit", fontSize: "inherit", lineHeight: "16px",
    fontFamily: "inherit", cursor: "pointer",
  };
  // 告警最多展示两条，其余折叠成「等 N 条」。
  const visibleScopeWarnings = (modelScopeWarnings ?? []).slice(0, 2);
  const hiddenScopeWarningCount = Math.max(0, (modelScopeWarnings ?? []).length - visibleScopeWarnings.length);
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
  const slashTriggerRef = useRef<HTMLButtonElement>(null);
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
      // 已经是 base64，**不再走降采样**；只把「已压缩」标记带回来，否则重试后标记会消失。
      setAttachedImages((prev) => [
        ...prev,
        ...images.map((image) => ({
          data: image.data,
          mimeType: image.mimeType,
          previewUrl: `data:${image.mimeType};base64,${image.data}`,
          ...(image.compressed ? { compressed: true } : {}),
        })),
      ]);
    },
    addFiles(files: File[]) {
      processFiles(files);
    },
    restoreSkill(skill) {
      // Prompt recovery: the expanded command was stripped back out of the restored
      // text (`stripPromptSkillPrefix`), so the chip is what carries it again.
      setAttachedSkill(skill);
    },
  }));

  const processImageFiles = useCallback(async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (!imageFiles.length) return;
    const newImages = await Promise.all(imageFiles.map(prepareAttachedImage));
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
      return modelList.map((m) => ({
        provider: m.provider, modelId: m.id, name: m.name, input: m.input,
        reasoning: m.reasoning, contextWindow: m.contextWindow,
      }));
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
  const hasSendContent = !!value.trim() || attachedImages.length > 0 || attachedDocs.length > 0 || attachedSkill !== null;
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
  // Each section is filtered **on its own**: a global sort of the flattened list would
  // pull `/compact` into the middle of the skill list and destroy the section semantics.
  // The flat list and both offsets must be derived from the filtered sections, or a row
  // index points at a command that is no longer drawn (Enter would insert the wrong one).
  const filteredNative = filterSlashSection(nativeSlashItems, slashQuery);
  const filteredShortcut = filterSlashSection(shortcutSlashItems, slashQuery);
  const filteredDynamic = filterSlashSection(dynamicSlashItems, slashQuery);
  // One flat list in render order: the sections are just headers, so ArrowUp/Down can
  // walk the whole menu. `slashOffset*` map a row back to its index in this array.
  const slashEntries: SlashMenuItem[] = [...filteredNative, ...filteredShortcut, ...filteredDynamic];
  const slashOffsetShortcut = filteredNative.length;
  const slashOffsetDynamic = filteredNative.length + filteredShortcut.length;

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
  const canAdjustTools = !!onToolPresetChange;
  const canAdjustMemory = !!onMemoryToolsChange;
  // 上下文圆环：思考强度的唯一入口在它的弹窗里，所以即使还没有用量数据
  // （新会话）也要渲染——否则思考强度在新会话里无处可达。
  const showContextRing = !!(contextUsage || sessionStats || canAdjustThinking || onCompact);
  const mobileModelSummary = currentName ?? "Select model";
  const mobileToolSummary = Object.entries(TOOL_PRESET_MAP).find(([, v]) => v === (toolPreset ?? "full"))?.[0] ?? "full";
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

  /**
   * One activation path for mouse and keyboard. `/compact` while a compaction is
   * running means "abort", not "insert" — that branch lives here so the two input
   * paths cannot drift.
   */
  const runSlashEntry = (command: string) => {
    setSlashDropdownOpen(false);
    setSlashActiveIndex(-1);
    if (command === "/compact" && isCompacting) {
      onAbortCompaction?.();
      return;
    }
    // A skill becomes a chip instead of text: the command must stay removable and
    // visible, and it is expanded back into text on send (`buildPromptWithSkill`).
    // A second pick *replaces* the chip — pi's `_expandSkillCommand()` only expands the
    // first command of a prompt, so a second chip could never take effect.
    if (isSkillCommand(command)) {
      setAttachedSkill({ command, label: command });
      // The filter box unmounts with the menu; without this the focus falls to <body>.
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    handleInsertSlashCommand(command);
  };

  /**
   * Keyboard navigation for the slash menu. It opens from a button (not by typing
   * `/`), so the focused element is the trigger: the handler sits on the wrapper and
   * sees its keydowns. Nothing is highlighted until the first Arrow key, so a plain
   * Enter on the trigger still means "close the menu" and never fires the first row.
   */
  const handleSlashKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!slashDropdownOpen) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (slashEntries.length === 0) return;
      event.preventDefault();
      setSlashActiveIndex((index) => (event.key === "ArrowDown"
        ? (index + 1) % slashEntries.length
        : (index - 1 + slashEntries.length) % slashEntries.length));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      if (slashEntries.length === 0) return;
      event.preventDefault();
      setSlashActiveIndex(event.key === "Home" ? 0 : slashEntries.length - 1);
      return;
    }
    if (event.key === "Enter") {
      // The filter input lives inside this wrapper, so its keydown bubbles up here. A
      // Chinese IME uses Enter to commit the composition — that must not insert a row.
      if (event.nativeEvent.isComposing) return;
      if (slashActiveIndex < 0 || slashActiveIndex >= slashEntries.length) return;
      event.preventDefault();
      runSlashEntry(slashEntries[slashActiveIndex].command);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // First Escape with a filter narrows nothing but the query; the next one closes.
      if (slashQuery) {
        setSlashQuery("");
        setSlashActiveIndex(-1);
        return;
      }
      setSlashDropdownOpen(false);
      setSlashActiveIndex(-1);
      slashTriggerRef.current?.focus();
    }
  };

  // Keep the highlighted row inside the capped scroll area (the panel is a fixed-height
  // flex column since 0.8.205, so a long skills list scrolls instead of overflowing).
  useEffect(() => {
    if (!slashDropdownOpen || slashActiveIndex < 0) return;
    const row = slashDropdownRef.current?.querySelector<HTMLElement>(`[data-slash-index="${slashActiveIndex}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [slashDropdownOpen, slashActiveIndex]);

  const handleSend = useCallback(() => {
    const msg = value.trim();
    if (!msg && !attachedImages.length && !attachedDocs.length && !attachedSkill) return;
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
    // The skill expands into text here — the prompt protocol stays text-only, so
    // there is no new wire field and the server is untouched.
    const finalMsg = buildPromptWithSkill(msg, attachedSkill);
    onSend(
      finalMsg,
      attachedImages.length ? attachedImages : undefined,
      attachedDocs.length ? attachedDocs : undefined,
      attachedSkill ?? undefined
    );
    setValue("");
    clearDraft(draftKey);
    clearAttachments();
    setAttachedSkill(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [value, attachedImages, attachedDocs, attachedSkill, currentModelSupportsImages, isStreaming, bashMode, bashExclude, trimmedComposerValue, onBash, onSend, clearAttachments, onCompact, onAbortCompaction, isCompacting, draftKey]);

  const sendQueued = useCallback((mode: "steer" | "followup") => {
    // Steering/follow-up queues text on the engine side (`_queueUserInput`), which expands
    // `/skill:` itself — so the composed text is what must be queued, and a chip left in
    // the composer while an empty string is queued was a silent no-op.
    const msg = buildPromptWithSkill(value.trim(), attachedSkill);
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
    setAttachedSkill(null);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }, [value, attachedImages, attachedDocs, attachedSkill, currentModelSupportsImages, onSteer, onFollowUp, clearAttachments, draftKey]);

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


  const renderModelSeat = () => (
    <ComposerModelMenu
      triggerRef={dropdownRef}
      panelRef={modelDropdownPanelRef}
      open={modelDropdownOpen}
      pane={modelMenuPane}
      anchorRect={modelDropdownRect}
      isMobile={isMobile}
      isStreaming={isStreaming}
      mobileCompactButtonSize={mobileCompactButtonSize}
      mobileCompactButtonPadding={mobileCompactButtonPadding}
      mobileSheetStyle={mobileSheetStyle}
      currentName={currentName}
      mobileModelSummary={mobileModelSummary}
      groups={modelsByProvider}
      model={model}
      onToggle={(anchor) => {
        if (anchor) setModelDropdownRect(anchor);
        setSlashDropdownOpen(false);
        setMemoryDropdownOpen(false);
        setToolDropdownOpen(false);
        setThinkingDropdownOpen(false);
        setMobileOverflowOpen(false);
        setModelMenuPane("root");
        setModelDropdownOpen((v) => !v);
      }}
      onClose={() => { setModelDropdownOpen(false); setModelMenuPane("root"); }}
      onPaneChange={setModelMenuPane}
      onModelChange={onModelChange}
      onSetModelAsDefault={onSetModelAsDefault}
      modelActionNotice={modelActionNotice}
      onOpenModelsSettings={onOpenModelsSettings}
      onOpenModelVisibility={onOpenModelVisibility}
    />
  );

  // 上下文圆环：坐在模型座右侧（原思考强度座的位置）。触发器流式期不禁用
  // （面板要看实时用量），只禁用面板内的控件——与模型座行为相反。
  const renderContextRing = () => (
    <ContextRing
      contextUsage={contextUsage ?? null}
      sessionStats={sessionStats ?? null}
      systemPrompt={systemPrompt}
      isMobile={isMobile}
      mobileSheetStyle={mobileSheetStyle}
      mobileSheetBackdropStyle={mobileSheetBackdropStyle}
      thinking={onThinkingLevelChange ? {
        level: thinkingLevel,
        availableLevels: availableThinkingLevels,
        levelMap: thinkingLevelMap,
        onChange: onThinkingLevelChange,
        onRemember: onRememberThinking,
        disabled: isStreaming,
      } : undefined}
      budget={{
        modelWindow: modelContextWindow ?? contextUsage?.contextWindow ?? null,
        budget: contextBudget ?? null,
        onChange: onContextBudgetChange,
        disabled: isStreaming,
      }}
      compact={onCompact ? {
        onCompact,
        onAbort: onAbortCompaction,
        isCompacting,
        error: compactError,
        info: compactInfo,
        retry: compactRetry,
        disabled: isStreaming,
      } : undefined}
    />
  );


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
        {/* Retry banner — the classifier (lib/provider-error.ts) owns the copy, so
            this line never shows a provider payload; the raw bytes live in the
            collapsed details row. Extracted so /smoke can assert both halves. */}
        {retryInfo && <RetryBanner info={retryInfo} compact={isMobile} />}
        {/* 模型目录加载失败：服务端固定文案 + 重试 */}
        {modelError && (
          <div role="alert" style={modelBannerErrorStyle}>
            <span style={{ flex: 1, minWidth: 0 }}>{modelError}</span>
            {onReloadModels && (
              <button type="button" onClick={onReloadModels} style={modelBannerButtonStyle}>重试</button>
            )}
          </div>
        )}
        {/* enabledModels 告警 */}
        {visibleScopeWarnings.length > 0 && (
          <div role="status" style={modelBannerWarnStyle}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {visibleScopeWarnings.join("；")}
              {hiddenScopeWarningCount > 0 && ` 等 ${hiddenScopeWarningCount} 条`}
            </span>
          </div>
        )}
        {/* 切模型失败：给具体原因 + 就地跳转设置 */}
        {modelActionError && (
          <div role="alert" style={modelBannerErrorStyle}>
            <span style={{ flex: 1, minWidth: 0 }}>{modelActionError}</span>
            {onOpenModelsSettings && (
              <button type="button" onClick={onOpenModelsSettings} style={modelBannerButtonStyle}>去配置模型</button>
            )}
            {onDismissModelActionError && (
              <button
                type="button"
                onClick={onDismissModelActionError}
                aria-label="关闭提示"
                style={{ ...modelBannerButtonStyle, border: "none", padding: "1px 4px" }}
              >
                ×
              </button>
            )}
          </div>
        )}
        {/* 持久化成功：菜单点完就关，所以提示落在 composer 上方（与失败提示同一位置） */}
        {modelActionNotice && (
          <div role="status" style={modelBannerNoticeStyle}>
            <span style={{ flex: 1, minWidth: 0 }}>{modelActionNotice}</span>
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
        {(attachedImages.length > 0 || attachedDocs.length > 0 || attachedSkill) && (
          <div style={{ marginBottom: 6 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
              {attachedSkill && (
                <span
                  data-composer-skill
                  data-composer-skill-command={attachedSkill.command}
                  title={attachedSkill.command}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "5px 8px 5px 10px",
                    background: "var(--bg-panel)",
                    border: "1px solid var(--border)",
                    borderRadius: 999,
                    maxWidth: 220,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11,
                      color: "var(--text)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      lineHeight: 1.3,
                    }}
                  >
                    {attachedSkill.label}
                  </span>
                  <button
                    onClick={() => setAttachedSkill(null)}
                    aria-label={`移除 ${attachedSkill.command}`}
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
                </span>
              )}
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
                  {/* 「已压缩」必须是**看得见**的字，不能只藏在 tooltip 里：这张图已经
                      不是用户选的那个文件（降采样，可能还退了 JPEG 丢了 alpha）。 */}
                  {img.compressed && (
                    <span
                      data-image-compressed
                      title="这张图超过了上传上限，已在粘贴时缩小/重编码后再附上"
                      style={{
                        position: "absolute", bottom: 3, left: 3,
                        padding: "0 3px", borderRadius: 3,
                        background: "rgba(0,0,0,0.62)", color: "#fff",
                        fontSize: 9, lineHeight: "12px",
                      }}
                    >
                      已压缩
                    </span>
                  )}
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
            <div ref={slashDropdownRef} style={{ position: "relative" }} onKeyDown={handleSlashKeyDown}>
                <button
                ref={slashTriggerRef}
                aria-haspopup="menu"
                aria-expanded={slashDropdownOpen}
                onClick={() => {
                  if (isStreaming) return;
                  setSlashActiveIndex(-1);
                  setSlashQuery("");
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
                  color: "var(--text-muted)",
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
                  e.currentTarget.style.color = "var(--text)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = slashDropdownOpen ? "var(--bg-hover)" : "none";
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
              >
                /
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
                      // Skill descriptions are `white-space: nowrap`, and a shrink-to-fit
                      // absolutely-positioned box takes their max-content width as its
                      // minimum — measured 3842px with the real skill set, i.e. most of the
                      // menu sat outside the window. Cap the width; the description span
                      // already has `min-width: 0` + ellipsis to truncate inside it.
                      maxWidth: "min(380px, calc(100vw - 24px))",
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                    }),
                    // The list is unbounded (every installed skill, prompt template and
                    // extension command lands here). Without a height cap the panel grew
                    // past the top of the viewport on desktop (it opens upward) and was
                    // clipped on mobile, and neither case could scroll: `overflow: hidden`
                    // on a content-sized box hides nothing and offers no scrollbar.
                    // Cap the box and let the inner `.slash-dropdown-scroll` scroll.
                    display: "flex",
                    flexDirection: "column",
                    maxHeight: isMobile ? "min(60dvh, 420px)" : "min(55vh, 420px)",
                    overflow: "hidden",
                  }}
                >
                  <div style={{ padding: "6px 6px 0", flexShrink: 0 }}>
                    <input
                      autoFocus
                      type="search"
                      role="searchbox"
                      aria-label="过滤命令"
                      data-slash-filter
                      value={slashQuery}
                      placeholder="过滤命令"
                      onChange={(event) => {
                        setSlashQuery(event.target.value);
                        // The highlighted index refers to the list that was drawn; a new
                        // query redraws it, so nothing may stay highlighted.
                        setSlashActiveIndex(-1);
                      }}
                      style={{
                        fontSize: 12,
                        padding: "6px 8px",
                        margin: "0 0 6px",
                        border: "1px solid var(--border)",
                        background: "var(--bg)",
                        color: "var(--text)",
                        borderRadius: 6,
                        outline: "none",
                        width: "100%",
                        boxSizing: "border-box",
                      }}
                    />
                  </div>
                  <div
                    style={{
                      padding: "6px 10px 4px",
                      fontSize: 10,
                      fontWeight: 600,
                      color: "var(--text-dim)",
                      textTransform: "uppercase",
                      letterSpacing: "0.07em",
                      borderBottom: "none",
                    }}
                  >
                    Commands
                  </div>
                  <div
                    className="slash-dropdown-scroll"
                    style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", overflowX: "hidden", overscrollBehavior: "contain" }}
                  >
                  {slashEntries.length === 0 && (
                    <div
                      className="slash-empty"
                      data-slash-empty
                      style={{ padding: "7px 10px", fontSize: 11, color: "var(--text-dim)" }}
                    >
                      无匹配命令
                    </div>
                  )}
                  {filteredNative.length > 0 && (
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
                      {filteredNative.map((item, index) => (
                        <button
                          key={item.command}
                          data-slash-index={index}
                          data-active={slashActiveIndex === index ? "true" : undefined}
                          onClick={() => runSlashEntry(item.command)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: isMobile ? 6 : 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: slashActiveIndex === index ? "var(--bg-hover)" : "none",
                            border: "none",
                            color: item.command === "/compact" && isCompacting ? "#ef4444" : "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={() => setSlashActiveIndex(index)}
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
                  {filteredShortcut.length > 0 && (
                    <>
                      <div
                        style={{
                          marginTop: filteredNative.length > 0 ? 2 : 0,
                          padding: "6px 10px 4px",
                          fontSize: 10,
                          fontWeight: 600,
                          color: "var(--text-dim)",
                          textTransform: "uppercase",
                          letterSpacing: "0.07em",
                          borderTop: filteredNative.length > 0 ? "1px solid var(--border)" : "none",
                        }}
                      >
                        Prompt Shortcuts
                      </div>
                      {filteredShortcut.map((item, index) => (
                        <button
                          key={item.command}
                          data-slash-index={slashOffsetShortcut + index}
                          data-active={slashActiveIndex === slashOffsetShortcut + index ? "true" : undefined}
                          onClick={() => runSlashEntry(item.command)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: slashActiveIndex === slashOffsetShortcut + index ? "var(--bg-hover)" : "none",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={() => setSlashActiveIndex(slashOffsetShortcut + index)}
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
                  {filteredDynamic.length > 0 && (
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
                      {filteredDynamic.map((item, index) => (
                        <button
                          key={item.command}
                          data-slash-index={slashOffsetDynamic + index}
                          data-active={slashActiveIndex === slashOffsetDynamic + index ? "true" : undefined}
                          onClick={() => runSlashEntry(item.command)}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            width: "100%",
                            padding: mobileCompactButtonPadding,
                            background: slashActiveIndex === slashOffsetDynamic + index ? "var(--bg-hover)" : "none",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            fontSize: isMobile ? 11 : 12,
                            textAlign: "left",
                          }}
                          onMouseEnter={() => setSlashActiveIndex(slashOffsetDynamic + index)}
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
            {/* Context ring sits right of the model seat (the old thinking seat's spot). */}
            {isMobile && showContextRing && renderContextRing()}


            {/* Mobile: three dots after model seat */}
            {isMobile && !isStreaming && (
              <ComposerOverflowMenu
                open={mobileOverflowOpen}
                triggerRef={mobileOverflowRef}
                sheetStyle={mobileSheetStyle}
                cardButtonStyle={mobileCardButtonStyle}
                iconColor={mobileOverflowIconColor}
                canSelectModel={canSelectModel}
                canAdjustTools={canAdjustTools}
                canAdjustMemory={canAdjustMemory}
                mobileModelSummary={mobileModelSummary}
                mobileToolSummary={mobileToolSummary}
                displayMemoryLabel={displayMemoryLabel}
                memoryEnabled={activeMemoryTools.length > 0}
                onToggle={() => {
                  setSlashDropdownOpen(false);
                  setMemoryDropdownOpen(false);
                  setModelDropdownOpen(false);
                  setToolDropdownOpen(false);
                  setThinkingDropdownOpen(false);
                  setMobileOverflowOpen((v) => !v);
                }}
                onOpenModel={() => {
                  setMobileOverflowOpen(false);
                  setToolDropdownOpen(false);
                  setThinkingDropdownOpen(false);
                  setMemoryDropdownOpen(false);
                  setModelDropdownOpen(true);
                  setModelMenuPane("model");
                }}
                onOpenTools={() => {
                  setMobileOverflowOpen(false);
                  setModelDropdownOpen(false);
                  setThinkingDropdownOpen(false);
                  setMemoryDropdownOpen(false);
                  setToolDropdownOpen(true);
                }}
                onOpenMemory={() => {
                  setMobileOverflowOpen(false);
                  setModelDropdownOpen(false);
                  setToolDropdownOpen(false);
                  setThinkingDropdownOpen(false);
                  setMemoryDropdownOpen(true);
                }}
              />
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
                      e.currentTarget.style.background = toolDropdownOpen ? "var(--bg-hover)" : "none";
                      e.currentTarget.style.color = "var(--text-muted)";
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


            {/* Model selector — desktop (dsh-style single seat). Thinking moved into the ring. */}
            {!isMobile && (canSelectModel || canAdjustThinking) && renderModelSeat()}

            {/* Context ring — right of the model seat (the old thinking seat's spot).
                Never disabled while streaming; only the panel's controls are idle-gated. */}
            {!isMobile && showContextRing && renderContextRing()}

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
