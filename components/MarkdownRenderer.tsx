"use client";

import type { AnchorHTMLAttributes, CSSProperties, ImgHTMLAttributes } from "react";
import { useMemo, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Streamdown } from "streamdown";
import { markdownRenderPlan, type MarkdownPrefixState } from "@/lib/markdown-prefix";
import type { ExtraProps } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { useTheme } from "@/hooks/useTheme";
import { MarkdownCodeBlock } from "@/components/MarkdownCodeBlock";
import { isMermaidLanguage, MermaidDiagram } from "@/components/MermaidDiagram";
import { WidgetRenderer } from "@/components/WidgetRenderer";
import { DiffBlock } from "@/components/DiffBlock";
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
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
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

function isDiffLanguage(language: string): boolean {
  const lang = language.trim().toLowerCase();
  return lang === "diff" || lang === "patch" || lang === "unified-diff";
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

function looksLikeFileLineRef(value: string): boolean {
  return /^(?:\.{1,2}\/|\/|~\/|[\w@.-]+\/)[\w@./+-]+\.[A-Za-z0-9]{1,12}:\d+$/.test(value.trim());
}

function autolinkFileLineRefs(markdown: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  return lines.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence || /\]\([^)]*$/.test(line)) return line;
    return line.replace(
      /(^|[\s([{"'])((?:\.{1,2}\/|\/|~\/|[\w@.-]+\/)[\w@./+-]+\.[A-Za-z0-9]{1,12}:\d+)\b/g,
      (_match, prefix: string, ref: string) => `${prefix}[${ref}](${ref})`,
    );
  }).join("\n");
}

function InlineFileLineCode({
  value,
  baseFilePath,
  cwd,
  onOpenLocalFile,
  onOpenFileAtLine,
}: {
  value: string;
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
}) {
  const code = (
    <code
      style={{
        background: "var(--bg-selected)",
        padding: "1px 4px",
        borderRadius: 3,
        fontFamily: "var(--font-mono)",
        fontSize: "0.9em",
      }}
    >
      {value}
    </code>
  );

  if (!looksLikeFileLineRef(value)) return code;
  return (
    <MarkdownLink
      href={value}
      baseFilePath={baseFilePath}
      cwd={cwd}
      onOpenLocalFile={onOpenLocalFile}
      onOpenFileAtLine={onOpenFileAtLine}
      style={{ textDecoration: "none" }}
    >
      {code}
    </MarkdownLink>
  );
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
  onOpenFileAtLine,
  title,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
}) {
  // Detect file:line pattern (e.g., "src/foo.py:42" → line 42)
  const lineMatch = href ? /^(.*):(\d+)$/.exec(href.replace(/[?#].*$/, "")) : null;
  const cleanHref = lineMatch ? lineMatch[1] : href;
  const fileLine = lineMatch ? parseInt(lineMatch[2], 10) : undefined;

  const resolvedPath = resolveLocalMarkdownPath(baseFilePath, cwd, cleanHref);
  const isLocalFile = !!resolvedPath;
  const isExternal = !!href && isExternalUrl(href);

  // Encode line info in href hash so TextFileViewer can detect it
  const hrefWithLine = resolvedPath && fileLine
    ? `${fileReadUrl(resolvedPath)}#L${fileLine}`
    : isLocalFile ? fileReadUrl(resolvedPath) : href;

  return (
    <a
      {...props}
      href={hrefWithLine}
      target={isExternal ? "_blank" : undefined}
      rel={isExternal ? "noreferrer" : undefined}
      onClick={(event) => {
        if (!resolvedPath) return;
        event.preventDefault();
        const fileName = getFileName(resolvedPath);
        if (onOpenFileAtLine) {
          onOpenFileAtLine(resolvedPath, fileName, fileLine);
        } else if (onOpenLocalFile) {
          onOpenLocalFile(resolvedPath, fileName);
        }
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
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onAcceptDiff,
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
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
}) {
  if (isMermaidLanguage(language)) {
    return <MermaidDiagram chart={code} />;
  }

  if (isDiffLanguage(language)) {
    return <DiffBlock code={code} onAcceptDiff={onAcceptDiff} agentRunning={agentRunning} />;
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
      activeFilePath={activeFilePath}
      agentRunning={agentRunning}
      onApplyToFile={onApplyToFile}
      onRunCode={onRunCode}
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
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
  ...props
}: React.HTMLAttributes<HTMLElement> & ExtraProps & {
  baseFilePath?: string;
  cwd?: string;
  onOpenLocalFile?: (filePath: string, fileName: string) => void;
  onWidgetSendMessage?: (message: string) => void;
  renderVisualCodeBlocks?: boolean;
  isStreaming?: boolean;
  testAsyncCodeDelayMs?: number;
  activeFilePath?: string | null;
  agentRunning?: boolean;
  onApplyToFile?: (code: string, language: string, targetFile?: string) => void;
  onRunCode?: (code: string, language: string) => void;
  onOpenFileAtLine?: (filePath: string, fileName: string, line?: number) => void;
  onAcceptDiff?: (code: string, filePath: string | null) => void;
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
      <InlineFileLineCode
        value={code}
        baseFilePath={baseFilePath}
        cwd={cwd}
        onOpenLocalFile={onOpenLocalFile}
        onOpenFileAtLine={onOpenFileAtLine}
      />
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
      activeFilePath={activeFilePath}
      agentRunning={agentRunning}
      onApplyToFile={onApplyToFile}
      onRunCode={onRunCode}
      onAcceptDiff={onAcceptDiff}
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
  activeFilePath,
  agentRunning,
  onApplyToFile,
  onRunCode,
  onOpenFileAtLine,
  onAcceptDiff,
}: Props) {
  const { isDark } = useTheme();
  const prefixStateRef = useRef<MarkdownPrefixState | null>(null);
  // Live values for frozen Streamdown trees (memo skips components prop changes).
  const liveRef = useRef({
    activeFilePath,
    agentRunning,
    onApplyToFile,
    onRunCode,
    onAcceptDiff,
    onOpenLocalFile,
    onOpenFileAtLine,
    onWidgetSendMessage,
    baseFilePath,
    cwd,
  });
  liveRef.current = {
    activeFilePath,
    agentRunning,
    onApplyToFile,
    onRunCode,
    onAcceptDiff,
    onOpenLocalFile,
    onOpenFileAtLine,
    onWidgetSendMessage,
    baseFilePath,
    cwd,
  };

  const shouldUseStreamdown =
    renderer === "streamdown" &&
    !baseFilePath &&
    !enableImageGallery;

  // Skip the whole-string autolink pass on the Streamdown path: split mode
  // autolinks prefix/tail separately, and a single tree only needs the tail.
  const renderedContent = useMemo(() => {
    if (shouldUseStreamdown) return content;
    if (!enableImageGallery && !onOpenFileAtLine) return content;
    const withGalleries = enableImageGallery ? preprocessImageGalleries(content) : content;
    return onOpenFileAtLine ? autolinkFileLineRefs(withGalleries) : withGalleries;
  }, [content, enableImageGallery, onOpenFileAtLine, shouldUseStreamdown]);
  const streamdownPlugins = useMemo(
    () => (isStreaming
      ? { cjk, math, mermaid }
      : { cjk, math, mermaid, code: createSharedShikiPlugin(isDark) }),
    [isDark, isStreaming],
  );

  if (shouldUseStreamdown) {
    const plan = markdownRenderPlan(content, prefixStateRef.current, {
      isStreaming,
      gallery: enableImageGallery,
    });
    prefixStateRef.current = plan.state;
    const streamdownBody = (
      body: string,
      mode: "static" | "streaming",
      animating: boolean,
      key?: string,
      wrapperClassName?: string,
    ) => (
      <div className={wrapperClassName}>
        <Streamdown
          key={key}
          mode={mode}
          isAnimating={animating}
          plugins={streamdownPlugins}
          components={{
            code: ({ children, className, node, ...props }) => {
              void node;
              const live = liveRef.current;
              return (
                <StreamdownCodeBlock
                  {...props}
                  node={node}
                  className={className}
                  baseFilePath={live.baseFilePath}
                  cwd={live.cwd}
                  onOpenLocalFile={live.onOpenLocalFile}
                  onWidgetSendMessage={live.onWidgetSendMessage}
                  renderVisualCodeBlocks={renderVisualCodeBlocks}
                  isStreaming={isStreaming}
                  testAsyncCodeDelayMs={testAsyncCodeDelayMs}
                  activeFilePath={live.activeFilePath}
                  agentRunning={live.agentRunning}
                  onApplyToFile={live.onApplyToFile}
                  onRunCode={live.onRunCode}
                  onOpenFileAtLine={live.onOpenFileAtLine}
                  onAcceptDiff={live.onAcceptDiff}
                >
                  {children}
                </StreamdownCodeBlock>
              );
            },
            a: ({ href, children, node, ...props }) => {
              void node;
              const live = liveRef.current;
              return (
                <MarkdownLink
                  {...props}
                  href={href}
                  baseFilePath={live.baseFilePath}
                  cwd={live.cwd}
                  onOpenLocalFile={live.onOpenLocalFile}
                  onOpenFileAtLine={live.onOpenFileAtLine}
                >
                  {children}
                </MarkdownLink>
              );
            },
            img: ({ src, alt, node, ...props }) => {
              void node;
              const live = liveRef.current;
              return (
                <MarkdownImage
                  {...props}
                  src={src}
                  alt={alt}
                  baseFilePath={live.baseFilePath}
                  cwd={live.cwd}
                  onOpenLocalFile={live.onOpenLocalFile}
                />
              );
            },
          }}
        >
          {body}
        </Streamdown>
      </div>
    );
    if (plan.mode === "split") {
      const frozenAutolinked = onOpenFileAtLine ? autolinkFileLineRefs(plan.prefix) : plan.prefix;
      const tailAutolinked = onOpenFileAtLine ? autolinkFileLineRefs(plan.tail) : plan.tail;
      return (
        <div className={className} style={style}>
          {streamdownBody(frozenAutolinked, "static", false, "frozen", "mb-2")}
          {streamdownBody(tailAutolinked, "streaming", true, "live")}
        </div>
      );
    }
    const single = onOpenFileAtLine ? autolinkFileLineRefs(plan.tail) : plan.tail;
    return (
      <div className={className} style={style}>
        {streamdownBody(single, isStreaming ? "streaming" : "static", !!isStreaming)}
      </div>
    );
  }

  return (
    <div className={className} style={style}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children, node }) {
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
                  activeFilePath={activeFilePath}
                  agentRunning={agentRunning}
                  onApplyToFile={onApplyToFile}
                  onRunCode={onRunCode}
                  onAcceptDiff={onAcceptDiff}
                />
              );
            }

            return (
              <InlineFileLineCode
                value={code}
                baseFilePath={baseFilePath}
                cwd={cwd}
                onOpenLocalFile={onOpenLocalFile}
                onOpenFileAtLine={onOpenFileAtLine}
              />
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
                onOpenFileAtLine={onOpenFileAtLine}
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
