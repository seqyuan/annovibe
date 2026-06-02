"use client";

import type { CSSProperties } from "react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { useTheme } from "@/hooks/useTheme";
import { isMermaidLanguage, MermaidDiagram } from "@/components/MermaidDiagram";
import { WidgetRenderer } from "@/components/WidgetRenderer";
import { parseShowWidgets } from "@/lib/widget-utils";
import { resolveCodeTheme } from "@/lib/code-theme";
import { encodeFilePathForApi, getFileName, normalizeFilePathSlashes } from "@/lib/file-paths";

interface Props {
  content: string;
  className?: string;
  style?: CSSProperties;
  codeBlockVariant?: "chat" | "file";
  baseFilePath?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onWidgetSendMessage?: (message: string) => void;
  renderVisualCodeBlocks?: boolean;
  enableImageGallery?: boolean;
}

interface MarkdownGalleryItem {
  src: string;
  alt?: string;
  caption?: string;
}

function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    return Promise.resolve();
  } catch {
    return Promise.reject();
  }
}

function getLanguage(className?: string): string {
  return className?.replace(/^language-/, "").trim() ?? "";
}

function isWidgetLanguage(language: string): boolean {
  return language.trim().toLowerCase() === "show-widget";
}

function isGalleryLanguage(language: string): boolean {
  return language.trim().toLowerCase() === "report-gallery";
}

function isVisualCodeBlock(language: string, code: string): boolean {
  const lang = language.trim().toLowerCase();
  const trimmed = code.trim();
  if (!trimmed) return false;

  if (lang === "svg" || (lang === "xml" && /^<svg[\s>]/i.test(trimmed))) {
    return /^<svg[\s>]/i.test(trimmed);
  }

  if (lang !== "html") return false;
  if (/<!doctype|<html[\s>]|<head[\s>]|<body[\s>]/i.test(trimmed)) return false;
  return /^<(style|svg|div|section|article|main|figure|canvas)\b/i.test(trimmed);
}

function isExternalUrl(value: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith("//");
}

function splitMarkdownUrl(value: string): string {
  const match = /^([^?#]*)(.*)$/.exec(value);
  return match?.[1] ?? value;
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function normalizeResolvedPath(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const absolute = normalized.startsWith("/");
  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push(part);
      continue;
    }
    parts.push(part);
  }
  return `${absolute ? "/" : ""}${parts.join("/")}`;
}

function dirname(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(0, index) : "";
}

function resolveLocalMarkdownPath(baseFilePath: string | undefined, url: string | undefined): string | null {
  if (!baseFilePath || !url) return null;
  if (url.startsWith("#") || isExternalUrl(url)) return null;

  const pathPart = splitMarkdownUrl(url);
  if (!pathPart) return null;

  const decodedPath = safeDecodeUri(pathPart);
  if (decodedPath.startsWith("/")) return normalizeResolvedPath(decodedPath);
  return normalizeResolvedPath(`${dirname(baseFilePath)}/${decodedPath}`);
}

function fileReadUrl(filePath: string): string {
  return `/api/files/${encodeFilePathForApi(filePath)}?type=read`;
}

function parseImageLine(line: string): MarkdownGalleryItem | null {
  const match = /^\s*!\[([^\]]*)\]\((.+)\)\s*$/.exec(line);
  if (!match) return null;
  const rawTarget = match[2]?.trim() ?? "";
  if (!rawTarget) return null;

  const titleMatch = /^(.+?)\s+(?:"[^"]*"|'[^']*')\s*$/.exec(rawTarget);
  return {
    alt: match[1]?.trim() || undefined,
    src: (titleMatch?.[1] ?? rawTarget).trim(),
  };
}

function parseItalicCaption(line: string): string | null {
  const match = /^\s*(?:_([^_]+)_|\*([^*]+)\*)\s*$/.exec(line);
  const caption = (match?.[1] ?? match?.[2] ?? "").trim();
  return caption || null;
}

function encodeGalleryFence(items: MarkdownGalleryItem[]): string {
  return [
    "```report-gallery",
    JSON.stringify(items, null, 2),
    "```",
  ].join("\n");
}

function preprocessImageGalleries(markdown: string): string {
  const lines = markdown.split("\n");
  const output: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const first = parseImageLine(lines[i]);
    if (!first) {
      output.push(lines[i]);
      i += 1;
      continue;
    }

    const items: MarkdownGalleryItem[] = [];
    let cursor = i;
    while (cursor < lines.length) {
      const image = parseImageLine(lines[cursor]);
      if (!image) break;

      let afterImage = cursor + 1;
      let captionCursor = afterImage;
      while (captionCursor < lines.length && !lines[captionCursor].trim()) captionCursor += 1;
      const caption = captionCursor < lines.length ? parseItalicCaption(lines[captionCursor]) : null;
      if (caption) {
        image.caption = caption;
        afterImage = captionCursor + 1;
      }
      items.push(image);

      let nextImage = afterImage;
      while (nextImage < lines.length && !lines[nextImage].trim()) nextImage += 1;
      if (!parseImageLine(lines[nextImage])) {
        cursor = afterImage;
        break;
      }
      cursor = nextImage;
    }

    if (items.length > 1 || items.some((item) => item.caption)) {
      output.push(encodeGalleryFence(items));
      i = cursor;
      continue;
    }

    output.push(lines[i]);
    i += 1;
  }

  return output.join("\n");
}

function parseGalleryItems(code: string): MarkdownGalleryItem[] | null {
  try {
    const parsed = JSON.parse(code) as unknown;
    if (!Array.isArray(parsed)) return null;
    const items = parsed.flatMap((item): MarkdownGalleryItem[] => {
      if (!item || typeof item !== "object") return [];
      const rec = item as Record<string, unknown>;
      if (typeof rec.src !== "string" || !rec.src.trim()) return [];
      return [{
        src: rec.src.trim(),
        alt: typeof rec.alt === "string" && rec.alt.trim() ? rec.alt.trim() : undefined,
        caption: typeof rec.caption === "string" && rec.caption.trim() ? rec.caption.trim() : undefined,
      }];
    });
    return items.length > 0 ? items.slice(0, 12) : null;
  } catch {
    return null;
  }
}

function ReportImageGallery({
  items,
  baseFilePath,
  onOpenLocalFile,
}: {
  items: MarkdownGalleryItem[];
  baseFilePath?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
}) {
  const single = items.length === 1;
  return (
    <div
      className="report-image-gallery"
      style={{
        display: "grid",
        gridTemplateColumns: single ? "minmax(0, 1fr)" : "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
        gap: 12,
        margin: "16px 0",
      }}
    >
      {items.map((item, index) => {
        const resolvedPath = resolveLocalMarkdownPath(baseFilePath, item.src);
        const src = resolvedPath ? fileReadUrl(resolvedPath) : item.src;
        const alt = item.alt ?? item.caption ?? `Figure ${index + 1}`;
        const image = (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={alt}
            loading="lazy"
            title={resolvedPath ?? item.src}
            style={{
              display: "block",
              width: "100%",
              maxHeight: single ? 520 : 340,
              objectFit: "contain",
              border: "1px solid var(--border)",
              borderRadius: 6,
              background: "var(--bg-panel)",
            }}
          />
        );
        return (
          <figure key={`${item.src}-${index}`} style={{ margin: 0, minWidth: 0 }}>
            {resolvedPath && onOpenLocalFile ? (
              <button
                type="button"
                onClick={() => onOpenLocalFile(resolvedPath, getFileName(resolvedPath))}
                title={`Open ${resolvedPath}`}
                style={{
                  display: "block",
                  width: "100%",
                  padding: 0,
                  border: "none",
                  background: "none",
                  cursor: "zoom-in",
                }}
              >
                {image}
              </button>
            ) : image}
            {item.caption && (
              <figcaption
                style={{
                  marginTop: 6,
                  color: "var(--text-muted)",
                  fontSize: 12,
                  lineHeight: 1.45,
                }}
              >
                {item.caption}
              </figcaption>
            )}
          </figure>
        );
      })}
    </div>
  );
}

function parseMarkdownWidget(code: string): { title?: string; code: string } | null {
  const segments = parseShowWidgets(`\`\`\`show-widget\n${code}\n\`\`\``);
  const widget = segments.find((segment) => segment.type === "widget");
  return widget?.type === "widget" ? { title: widget.title, code: widget.code } : null;
}

function MarkdownCodeBlock({
  code,
  language,
  variant,
}: {
  code: string;
  language: string;
  variant: "chat" | "file";
}) {
  const { isDark } = useTheme();
  const [copied, setCopied] = useState(false);
  const showLineNumbers = variant === "chat";

  const copy = () => {
    copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      className={`markdown-code-block markdown-code-block-${variant}`}
      style={{
        position: "relative",
        marginTop: variant === "file" ? 12 : 4,
        marginBottom: variant === "file" ? 12 : 4,
        borderRadius: 6,
        overflow: "hidden",
        border: "1px solid var(--border)",
      }}
    >
      <div
        style={{
          padding: "3px 10px",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{language || "text"}</span>
        <button
          onClick={copy}
          style={{
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 11,
          }}
        >
          {copied ? "copied" : "copy"}
        </button>
      </div>
      <SyntaxHighlighter
        language={language || "text"}
        style={resolveCodeTheme(isDark)}
        showLineNumbers={showLineNumbers}
        lineNumberStyle={{ color: "var(--text-dim)", fontStyle: "normal" }}
        customStyle={{
          margin: 0,
          padding: variant === "file" ? "12px 16px" : "10px 12px",
          fontSize: variant === "file" ? 13 : 12.5,
          lineHeight: 1.6,
          borderRadius: 0,
          background: "var(--bg)",
        }}
        codeTagProps={{ style: { fontFamily: "var(--font-mono)" } }}
      >
        {code}
      </SyntaxHighlighter>
    </div>
  );
}

export function MarkdownRenderer({
  content,
  className = "markdown-body",
  style,
  codeBlockVariant = "chat",
  baseFilePath,
  onOpenLocalFile,
  onWidgetSendMessage,
  renderVisualCodeBlocks = false,
  enableImageGallery = false,
}: Props) {
  const renderedContent = enableImageGallery ? preprocessImageGalleries(content) : content;

  return (
    <div className={className} style={style}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children, node, ...props }) {
            void node;
            const language = getLanguage(className);
            const raw = String(children);
            const code = raw.replace(/\n$/, "");
            const isBlock = className?.includes("language-") || raw.includes("\n");

            if (isBlock && isMermaidLanguage(language)) {
              return <MermaidDiagram chart={code} />;
            }

            if (isBlock && isWidgetLanguage(language)) {
              const widget = parseMarkdownWidget(code);
              if (widget) {
                return (
                  <WidgetRenderer
                    code={widget.code}
                    isStreaming={false}
                    title={widget.title}
                    onSendMessage={onWidgetSendMessage}
                  />
                );
              }
            }

            if (isBlock && isGalleryLanguage(language)) {
              const items = parseGalleryItems(code);
              if (items) {
                return (
                  <ReportImageGallery
                    items={items}
                    baseFilePath={baseFilePath}
                    onOpenLocalFile={onOpenLocalFile}
                  />
                );
              }
            }

            if (isBlock && renderVisualCodeBlocks && isVisualCodeBlock(language, code)) {
              return (
                <WidgetRenderer
                  code={code}
                  isStreaming={false}
                  title={`${language || "visual"} preview`}
                  onSendMessage={onWidgetSendMessage}
                />
              );
            }

            if (isBlock) {
              return (
                <MarkdownCodeBlock
                  code={code}
                  language={language}
                  variant={codeBlockVariant}
                />
              );
            }

            return (
              <code
                style={{
                  background: "var(--bg-selected)",
                  padding: "1px 4px",
                  borderRadius: 3,
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.9em",
                }}
                {...props}
              >
                {children}
              </code>
            );
          },
          pre({ children }) {
            return <>{children}</>;
          },
          a({ href, children, node, ...props }) {
            void node;
            const resolvedPath = resolveLocalMarkdownPath(baseFilePath, href);
            const isLocalFile = !!resolvedPath;
            const isExternal = !!href && isExternalUrl(href);

            return (
              <a
                {...props}
                href={isLocalFile ? fileReadUrl(resolvedPath) : href}
                target={isExternal ? "_blank" : undefined}
                rel={isExternal ? "noreferrer" : undefined}
                onClick={(event) => {
                  if (!resolvedPath || !onOpenLocalFile) return;
                  event.preventDefault();
                  onOpenLocalFile(resolvedPath, getFileName(resolvedPath));
                }}
                title={isLocalFile ? resolvedPath : props.title}
              >
                {children}
              </a>
            );
          },
          img({ src, alt, node, ...props }) {
            void node;
            const source = typeof src === "string" ? src : undefined;
            const resolvedPath = resolveLocalMarkdownPath(baseFilePath, source);
            const resolvedSrc = resolvedPath ? fileReadUrl(resolvedPath) : source;
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                {...props}
                src={resolvedSrc}
                alt={alt ?? ""}
                loading="lazy"
                title={resolvedPath ?? props.title}
              />
            );
          },
        }}
      >
        {renderedContent}
      </ReactMarkdown>
    </div>
  );
}
