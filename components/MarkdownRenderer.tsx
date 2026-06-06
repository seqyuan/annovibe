"use client";

import type { AnchorHTMLAttributes, CSSProperties, ImgHTMLAttributes } from "react";
import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Streamdown } from "streamdown";
import type { ExtraProps } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { useTheme } from "@/hooks/useTheme";
import { MarkdownCodeBlock } from "@/components/MarkdownCodeBlock";
import { isMermaidLanguage, MermaidDiagram } from "@/components/MermaidDiagram";
import { WidgetRenderer } from "@/components/WidgetRenderer";
import { createSharedShikiPlugin } from "@/lib/streamdown-shiki-plugin";
import { parseShowWidgets } from "@/lib/widget-utils";
import { encodeFilePathForApi, getFileName, resolveLocalPath } from "@/lib/file-paths";

interface Props {
  content: string;
  className?: string;
  style?: CSSProperties;
  codeBlockVariant?: "chat" | "file";
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onWidgetSendMessage?: (message: string) => void;
  renderVisualCodeBlocks?: boolean;
  enableImageGallery?: boolean;
  /** When true, skip Shiki highlighting and show plain text to avoid excessive async work during streaming. */
  isStreaming?: boolean;
  renderer?: "react-markdown" | "streamdown";
  testAsyncCodeDelayMs?: number;
}

interface MarkdownGalleryItem {
  src: string;
  alt?: string;
  caption?: string;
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

function resolveLocalMarkdownPath(
  baseFilePath: string | undefined,
  cwd: string | undefined,
  url: string | undefined,
): string | null {
  if (!url) return null;
  if (url.startsWith("#") || isExternalUrl(url)) return null;

  const pathPart = splitMarkdownUrl(url);
  if (!pathPart) return null;

  const decodedPath = safeDecodeUri(pathPart);
  return resolveLocalPath(decodedPath, cwd, baseFilePath);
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
  cwd,
  onOpenLocalFile,
}: {
  items: MarkdownGalleryItem[];
  baseFilePath?: string;
  cwd?: string;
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
        const resolvedPath = resolveLocalMarkdownPath(baseFilePath, cwd, item.src);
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

function MarkdownLink({
  href,
  children,
  baseFilePath,
  cwd,
  onOpenLocalFile,
  title,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
}) {
  const resolvedPath = resolveLocalMarkdownPath(baseFilePath, cwd, href);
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
      title={isLocalFile ? resolvedPath : title}
    >
      {children}
    </a>
  );
}

function MarkdownImage({
  src,
  alt,
  title,
  baseFilePath,
  cwd,
  onOpenLocalFile,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & {
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
}) {
  const source = typeof src === "string" ? src : undefined;
  const resolvedPath = resolveLocalMarkdownPath(baseFilePath, cwd, source);
  const resolvedSrc = resolvedPath ? fileReadUrl(resolvedPath) : source;
  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...props}
      src={resolvedSrc}
      alt={alt ?? ""}
      loading="lazy"
      title={resolvedPath ?? title}
      style={{
        ...(props.style ?? {}),
        cursor: resolvedSrc ? "zoom-in" : props.style?.cursor,
      }}
    />
  );

  if (!resolvedSrc) return image;

  return (
    <a
      href={resolvedSrc}
      target="_blank"
      rel="noreferrer"
      title={resolvedPath ?? title ?? "Open image"}
      style={{ display: "inline-block", maxWidth: "100%" }}
      onClick={(event) => {
        if (!resolvedPath || !onOpenLocalFile) return;
        event.preventDefault();
        onOpenLocalFile(resolvedPath, getFileName(resolvedPath));
      }}
    >
      {image}
    </a>
  );
}

function MarkdownBlockRenderer({
  code,
  language,
  variant,
  isStreaming = false,
  baseFilePath,
  cwd,
  onOpenLocalFile,
  onWidgetSendMessage,
  renderVisualCodeBlocks = false,
  testAsyncCodeDelayMs = 0,
}: {
  code: string;
  language: string;
  variant: "chat" | "file";
  isStreaming?: boolean;
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onWidgetSendMessage?: (message: string) => void;
  renderVisualCodeBlocks?: boolean;
  testAsyncCodeDelayMs?: number;
}) {
  if (isMermaidLanguage(language)) {
    return <MermaidDiagram chart={code} />;
  }

  if (isWidgetLanguage(language)) {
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

  if (isGalleryLanguage(language)) {
    const items = parseGalleryItems(code);
    if (items) {
      return (
        <ReportImageGallery
          items={items}
          baseFilePath={baseFilePath}
          cwd={cwd}
          onOpenLocalFile={onOpenLocalFile}
        />
      );
    }
  }

  if (renderVisualCodeBlocks && isVisualCodeBlock(language, code)) {
    return (
      <WidgetRenderer
        code={code}
        isStreaming={false}
        title={`${language || "visual"} preview`}
        onSendMessage={onWidgetSendMessage}
      />
    );
  }

  return (
    <MarkdownCodeBlock
      code={code}
      language={language}
      variant={variant}
      isStreaming={isStreaming}
      testAsyncDelayMs={testAsyncCodeDelayMs}
    />
  );
}

function StreamdownCodeBlock({
  children,
  className,
  node,
  baseFilePath,
  cwd,
  onOpenLocalFile,
  onWidgetSendMessage,
  renderVisualCodeBlocks = false,
  isStreaming = false,
  testAsyncCodeDelayMs = 0,
  ...props
}: React.HTMLAttributes<HTMLElement> & ExtraProps & {
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onWidgetSendMessage?: (message: string) => void;
  renderVisualCodeBlocks?: boolean;
  isStreaming?: boolean;
  testAsyncCodeDelayMs?: number;
}) {
  void node;
  const blockProps = props as React.HTMLAttributes<HTMLElement> & {
    "data-incomplete"?: boolean | string;
  };
  const codeValue = typeof children === "string"
    ? children
    : Array.isArray(children)
      ? children.map((child) => typeof child === "string" ? child : "").join("")
      : "";
  const code = codeValue.replace(/\n$/, "");
  const language = getLanguage(className);
  const isBlock = "data-block" in props;

  if (!isBlock) {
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
  }

  return (
    <MarkdownBlockRenderer
      code={code}
      language={language}
      variant="chat"
      isStreaming={isStreaming || !!blockProps["data-incomplete"]}
      baseFilePath={baseFilePath}
      cwd={cwd}
      onOpenLocalFile={onOpenLocalFile}
      onWidgetSendMessage={onWidgetSendMessage}
      renderVisualCodeBlocks={renderVisualCodeBlocks}
      testAsyncCodeDelayMs={testAsyncCodeDelayMs}
    />
  );
}

export function MarkdownRenderer({
  content,
  className = "markdown-body",
  style,
  codeBlockVariant = "chat",
  baseFilePath,
  cwd,
  onOpenLocalFile,
  onWidgetSendMessage,
  renderVisualCodeBlocks = false,
  enableImageGallery = false,
  isStreaming = false,
  renderer = "react-markdown",
  testAsyncCodeDelayMs = 0,
}: Props) {
  const { isDark } = useTheme();
  const renderedContent = enableImageGallery ? preprocessImageGalleries(content) : content;
  const streamdownPlugins = useMemo(
    () => (isStreaming
      ? { cjk, math, mermaid }
      : { cjk, math, mermaid, code: createSharedShikiPlugin(isDark) }),
    [isDark, isStreaming],
  );

  const shouldUseStreamdown =
    renderer === "streamdown" &&
    !baseFilePath &&
    !enableImageGallery;

  if (shouldUseStreamdown) {
    return (
      <div className={className} style={style}>
        <Streamdown
          mode={isStreaming ? "streaming" : "static"}
          isAnimating={!!isStreaming}
          plugins={streamdownPlugins}
          components={{
            code: ({ children, className, node, ...props }) => {
              void node;
              return (
                <StreamdownCodeBlock
                  {...props}
                  node={node}
                  className={className}
                  baseFilePath={baseFilePath}
                  cwd={cwd}
                  onOpenLocalFile={onOpenLocalFile}
                  onWidgetSendMessage={onWidgetSendMessage}
                  renderVisualCodeBlocks={renderVisualCodeBlocks}
                  isStreaming={isStreaming}
                  testAsyncCodeDelayMs={testAsyncCodeDelayMs}
                >
                  {children}
                </StreamdownCodeBlock>
              );
            },
            a: ({ href, children, node, ...props }) => {
              void node;
              return (
                <MarkdownLink
                  {...props}
                  href={href}
                  baseFilePath={baseFilePath}
                  cwd={cwd}
                  onOpenLocalFile={onOpenLocalFile}
                >
                  {children}
                </MarkdownLink>
              );
            },
            img: ({ src, alt, node, ...props }) => {
              void node;
              return (
                <MarkdownImage
                  {...props}
                  src={src}
                  alt={alt}
                  baseFilePath={baseFilePath}
                  cwd={cwd}
                  onOpenLocalFile={onOpenLocalFile}
                />
              );
            },
          }}
        >
          {renderedContent}
        </Streamdown>
      </div>
    );
  }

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

            if (isBlock) {
              return (
                <MarkdownBlockRenderer
                  code={code}
                  language={language}
                  variant={codeBlockVariant}
                  isStreaming={isStreaming}
                  baseFilePath={baseFilePath}
                  cwd={cwd}
                  onOpenLocalFile={onOpenLocalFile}
                  onWidgetSendMessage={onWidgetSendMessage}
                  renderVisualCodeBlocks={renderVisualCodeBlocks}
                  testAsyncCodeDelayMs={testAsyncCodeDelayMs}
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
            return (
              <MarkdownLink
                {...props}
                href={href}
                baseFilePath={baseFilePath}
                cwd={cwd}
                onOpenLocalFile={onOpenLocalFile}
              >
                {children}
              </MarkdownLink>
            );
          },
          img({ src, alt, node, ...props }) {
            void node;
            return (
              <MarkdownImage
                {...props}
                src={src}
                alt={alt}
                baseFilePath={baseFilePath}
                cwd={cwd}
                onOpenLocalFile={onOpenLocalFile}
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
