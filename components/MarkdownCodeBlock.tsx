"use client";

import { useState } from "react";
import { CodeBlock, CodeBlockContent, CodeBlockHeader, CodeBlockHeaderAction } from "@/components/CodeBlock";
import { ShikiCodeBlock } from "@/components/ShikiCodeBlock";
import { copyText } from "@/lib/clipboard";

interface MarkdownCodeBlockProps {
  code: string;
  language: string;
  variant: "chat" | "file";
  isStreaming?: boolean;
  testAsyncDelayMs?: number;
}

export function MarkdownCodeBlock({
  code,
  language,
  variant,
  isStreaming = false,
  testAsyncDelayMs = 0,
}: MarkdownCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const showLineNumbers = variant === "chat";

  const normalizedCode = code.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const totalLines = normalizedCode.split("\n").length;
  const langLabel = language || "text";

  const copy = () => {
    copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const copyMarkdown = () => {
    const safeLang = language || "";
    const fence = code.includes("```") ? "````" : "```";
    const markdown = `${fence}${safeLang}\n${code}\n${fence}`;
    copyText(markdown).then(() => {
      setCopiedMarkdown(true);
      setTimeout(() => setCopiedMarkdown(false), 1500);
    });
  };

  const body = isStreaming ? (
    <pre
      data-highlight-source="raw"
      data-highlight-language={langLabel}
      style={{
        margin: 0,
        padding: "10px 12px",
        fontSize: 12.5,
        lineHeight: 1.6,
        overflow: "auto",
        background: "var(--bg)",
        fontFamily: "var(--font-mono)",
        whiteSpace: "pre-wrap",
        wordBreak: "break-all",
        color: "var(--text)",
      }}
    >
      <code>{code}</code>
    </pre>
  ) : (
    <ShikiCodeBlock
      code={code}
      language={langLabel}
      showLineNumbers={showLineNumbers}
      testAsyncDelayMs={testAsyncDelayMs}
    />
  );

  return (
    <CodeBlock
      className={`markdown-code-block markdown-code-block-${variant}`}
      style={{
        marginTop: variant === "file" ? 12 : 4,
        marginBottom: variant === "file" ? 12 : 4,
      }}
    >
      <CodeBlockHeader
        title={langLabel}
        actions={(
          <>
            <CodeBlockHeaderAction
              onClick={copyMarkdown}
              title="Copy as Markdown fence"
              ariaLabel="Copy as Markdown fence"
              label="markdown"
              activeLabel="md copied"
              active={copiedMarkdown}
            />
            <CodeBlockHeaderAction
              onClick={copy}
              ariaLabel="Copy code"
              label="copy"
              activeLabel="copied"
              active={copied}
            />
          </>
        )}
      />
      <CodeBlockContent totalLines={totalLines}>
        {body}
      </CodeBlockContent>
    </CodeBlock>
  );
}
