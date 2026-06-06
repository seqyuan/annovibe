"use client";

import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { CodeBlock, CodeBlockHeader, CodeBlockHeaderAction } from "@/components/CodeBlock";
import { copyText } from "@/lib/clipboard";
import { resolveCodeTheme } from "@/lib/code-theme";

interface FileCodeSurfaceProps {
  code: string;
  language: string;
  isDark: boolean;
  wrapLines?: boolean;
}

function displayLanguage(language: string): string {
  if (language === "text" || language === "csv" || language === "tsv") return "plaintext";
  return language || "plaintext";
}

export function FileCodeSurface({
  code,
  language,
  isDark,
  wrapLines = false,
}: FileCodeSurfaceProps) {
  const renderedLanguage = displayLanguage(language);
  const lineCount = code.split("\n").length;

  return (
    <CodeBlock
      style={{
        border: "none",
        borderRadius: 0,
        minHeight: "100%",
      }}
    >
      <CodeBlockHeader
        title={`${renderedLanguage} · ${lineCount} lines`}
        actions={(
          <CodeBlockHeaderAction
            onClick={() => {
              void copyText(code);
            }}
            ariaLabel="Copy file contents"
            title="Copy file contents"
            label="copy"
          />
        )}
        style={{
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg)",
        }}
      />
      <SyntaxHighlighter
        language={renderedLanguage}
        style={resolveCodeTheme(isDark)}
        showLineNumbers
        lineNumberStyle={{
          color: "var(--text-dim)",
          fontStyle: "normal",
          minWidth: "3em",
          paddingRight: "1em",
        }}
        customStyle={{
          margin: 0,
          padding: "12px 0",
          background: "var(--bg)",
          fontSize: 13,
          lineHeight: 1.6,
          fontFamily: "var(--font-mono)",
          minHeight: "100%",
        }}
        codeTagProps={{ style: { fontFamily: "var(--font-mono)" } }}
        wrapLongLines={wrapLines}
      >
        {code}
      </SyntaxHighlighter>
    </CodeBlock>
  );
}
