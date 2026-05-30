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
}: Props) {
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
        {content}
      </ReactMarkdown>
    </div>
  );
}
