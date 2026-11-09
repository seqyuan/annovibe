"use client";

import { useEffect, useMemo, useState } from "react";
import { FileViewer } from "@/components/FileViewer";
import {
  FileStatusBar,
  FileToolbarButton,
  FileViewerBody,
  FileViewerEmptyState,
  FileViewerRoot,
  LiveIndicator,
  SegmentedToggle,
} from "@/components/FileViewerParts";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { MessageView } from "@/components/MessageView";
import { ExtensionStatusBar, ExtensionBelowEditorBar } from "@/components/ExtensionUi";
import { RetryBanner } from "@/components/RetryBanner";
import { classifyExtensionWidgets, summarizeSubagentSnapshot } from "@/lib/subagent-widget";
import type { SubagentSnapshot } from "@/lib/subagent-widget";
import { SubagentPanel, type SubagentRun } from "@/components/SubagentPanel";
import {
  applyAccepted,
  parseControlCapabilities,
  type SubagentControlBinding,
  type SubagentTargetMap,
} from "@/lib/subagent-control";
import type { SubagentControlCapabilities, SubagentCostSnapshot, SubagentUsageSnapshot } from "@/lib/types";
import type { SubagentCeilingSnapshotWire } from "@/lib/subagent-ceiling-model";
import { classifyProviderError } from "@/lib/provider-error";
import {
  ProcessPanel,
  ProcessPanelContent,
  ProcessPanelGroup,
  ProcessPanelRoot,
  ProcessPanelSummary,
  ProcessPanelThinking,
  ProcessPanelTool,
} from "@/components/ProcessPanel";
import { TerminalOutput } from "@/components/TerminalOutput";
import { ToolResultPreview } from "@/components/ToolResultPreview";
import { TextShimmer, SurfaceShimmer } from "@/components/Shimmer";
import { ToolStatusBadge } from "@/components/ToolStatusBadge";
import { CodeBlock, CodeBlockContent, CodeBlockHeader, CodeBlockHeaderAction } from "@/components/CodeBlock";
import { Thinking } from "@/components/ThinkingPanel";
import { ToolCall } from "@/components/ToolCallPanel";
import { DocumentSurface } from "@/components/viewers/DocumentSurface";
import {
  DocumentOutline,
  DocumentOutlineGrid,
  DocumentOutlineItem,
} from "@/components/viewers/DocumentOutline";
import {
  DocumentCanvasBody,
  DocumentCanvasCard,
  DocumentCanvasHeader,
  DocumentCanvasStage,
} from "@/components/viewers/DocumentCanvas";
import { useTheme } from "@/hooks/useTheme";
import { useSmokeRepoRoot } from "./SmokeEnv";
import type { AssistantMessage, CustomMessage, ToolCallContent, ToolResultMessage, UserMessage } from "@/lib/types";

const SMOKE_CWD = "/tmp/annovibe-smoke";
const FILE_VIEWER_SMOKE_PATH = `${SMOKE_CWD}/README.smoke.md`;
const FIXTURE_BASE_TIMESTAMP = Date.UTC(2026, 5, 6, 6, 26, 0);

function fixtureTimestamp(offsetMinutes = 0): number {
  return FIXTURE_BASE_TIMESTAMP + offsetMinutes * 60_000;
}

const GALLERY_IMAGE_1 = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22640%22%20height%3D%22360%22%20viewBox%3D%220%200%20640%20360%22%3E%3Crect%20width%3D%22640%22%20height%3D%22360%22%20rx%3D%2224%22%20fill%3D%22%23f3f4f6%22%2F%3E%3Crect%20x%3D%2232%22%20y%3D%2232%22%20width%3D%22576%22%20height%3D%22296%22%20rx%3D%2220%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%23d1d5db%22%2F%3E%3Ccircle%20cx%3D%22132%22%20cy%3D%22140%22%20r%3D%2256%22%20fill%3D%22%2360a5fa%22%2F%3E%3Crect%20x%3D%22216%22%20y%3D%2296%22%20width%3D%22272%22%20height%3D%2220%22%20rx%3D%2210%22%20fill%3D%22%23111827%22%2F%3E%3Crect%20x%3D%22216%22%20y%3D%22132%22%20width%3D%22208%22%20height%3D%2216%22%20rx%3D%228%22%20fill%3D%22%236b7280%22%2F%3E%3Crect%20x%3D%22216%22%20y%3D%22162%22%20width%3D%22168%22%20height%3D%2216%22%20rx%3D%228%22%20fill%3D%22%239ca3af%22%2F%3E%3Crect%20x%3D%22216%22%20y%3D%22214%22%20width%3D%22128%22%20height%3D%2236%22%20rx%3D%2210%22%20fill%3D%22%232563eb%22%2F%3E%3Ctext%20x%3D%22280%22%20y%3D%22237%22%20font-family%3D%22Arial%2C%20sans-serif%22%20font-size%3D%2216%22%20text-anchor%3D%22middle%22%20fill%3D%22%23ffffff%22%3EAlpha%3C%2Ftext%3E%3C%2Fsvg%3E";
const GALLERY_IMAGE_2 = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22640%22%20height%3D%22360%22%20viewBox%3D%220%200%20640%20360%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22g%22%20x1%3D%220%22%20x2%3D%221%22%20y1%3D%220%22%20y2%3D%221%22%3E%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%23fef3c7%22%2F%3E%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%23fde68a%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Crect%20width%3D%22640%22%20height%3D%22360%22%20rx%3D%2224%22%20fill%3D%22url%28%23g%29%22%2F%3E%3Cpath%20d%3D%22M72%20272L184%20160L272%20224L376%20112L520%20240%22%20fill%3D%22none%22%20stroke%3D%22%23d97706%22%20stroke-width%3D%2218%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%2F%3E%3Ccircle%20cx%3D%22184%22%20cy%3D%22160%22%20r%3D%2218%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%23d97706%22%20stroke-width%3D%228%22%2F%3E%3Ccircle%20cx%3D%22376%22%20cy%3D%22112%22%20r%3D%2218%22%20fill%3D%22%23ffffff%22%20stroke%3D%22%23d97706%22%20stroke-width%3D%228%22%2F%3E%3Crect%20x%3D%2272%22%20y%3D%2248%22%20width%3D%22212%22%20height%3D%2228%22%20rx%3D%2214%22%20fill%3D%22%2378350f%22%20opacity%3D%220.9%22%2F%3E%3Ctext%20x%3D%22178%22%20y%3D%2268%22%20font-family%3D%22Arial%2C%20sans-serif%22%20font-size%3D%2218%22%20text-anchor%3D%22middle%22%20fill%3D%22%23fff7ed%22%3EBeta%20trend%3C%2Ftext%3E%3C%2Fsvg%3E";

const ASSISTANT_MARKDOWN = `
# Generative UI Smoke

Inline code: \`const answer = 42\`

Inline math: $E=mc^2$

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

## JavaScript

\`\`\`js
export function sum(a, b) {
  return a + b;
}

console.log(sum(20, 22));
\`\`\`

## Shell

\`\`\`sh
printf '\\033[31mred\\033[0m\\n'
git diff --color=always
\`\`\`

## TypeScript

\`\`\`ts
type Sample = {
  id: string;
  count: number;
};

const item: Sample = { id: "alpha", count: 3 };
\`\`\`

## Mermaid

\`\`\`mermaid
flowchart LR
  User --> UI
  UI --> Streamdown
  Streamdown --> Shiki
\`\`\`

## Widget

\`\`\`show-widget
{
  "title": "Smoke Widget",
  "widget_code": "<div style=\\"padding:16px;border:1px solid var(--border);border-radius:8px;background:var(--bg-panel);font-family:var(--font-mono);\\"><div style=\\"font-size:12px;color:var(--text-dim);margin-bottom:8px;\\">show-widget</div><div style=\\"display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;\\"><div style=\\"padding:10px;border-radius:6px;background:var(--bg);border:1px solid var(--border);\\">A</div><div style=\\"padding:10px;border-radius:6px;background:var(--bg);border:1px solid var(--border);\\">B</div><div style=\\"padding:10px;border-radius:6px;background:var(--bg);border:1px solid var(--border);\\">C</div></div></div>"
}
\`\`\`

## Gallery

\`\`\`report-gallery
[
  {
    "src": "${GALLERY_IMAGE_1}",
    "alt": "Alpha card",
    "caption": "Inline SVG gallery item"
  },
  {
    "src": "${GALLERY_IMAGE_2}",
    "alt": "Beta trend",
    "caption": "Second inline gallery item"
  }
]
\`\`\`
`;

const LONG_CODE = Array.from({ length: 32 }, (_value, index) => `line ${String(index + 1).padStart(2, "0")} = ${index + 1}`).join("\n");

const ANSI_TEXT = [
  "\u001b[32mPASS\u001b[0m npm run lint",
  "\u001b[33mWARN\u001b[0m long output collapsed below",
  "\u001b[31mERR\u001b[0m simulated stderr line",
].join("\n");

const FILE_VIEWER_MARKDOWN = `# Smoke File

This markdown preview validates the real file viewer integration.

\`\`\`ts
export const smokeValue = 42;
console.log(smokeValue);
\`\`\`
`;

const SHIKI_CACHE_CODE = `type CacheProbe = {
  key: string;
  value: number;
};

const cacheProbe: CacheProbe = { key: "alpha", value: 42 };
console.log(cacheProbe);
`;

const SHIKI_UNKNOWN_LANGUAGE = `\`\`\`mysterydsl
foo: alpha
bar -> beta
emit "plain text fallback"
\`\`\`
`;

const SHORT_CODE = `\`\`\`ts
const shortValue = 7;
console.log(shortValue);
\`\`\``;

const SHIKI_ASYNC_CODE = `const delayedValue = [1, 2, 3].map((value) => value * 2);
console.log(delayedValue.join(", "));
`;

const VISUAL_HTML = [
  '<div data-visual-smoke="true" style="padding:12px;border:1px solid #94a3b8;border-radius:8px;background:#f8fafc;color:#0f172a">',
  "  <strong>Visual preview</strong>",
  "  <div>Rendered from html fence</div>",
  "</div>",
].join("\n");
const VISUAL_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120">',
  '  <rect width="320" height="120" rx="18" fill="#e2e8f0" />',
  '  <rect x="18" y="18" width="284" height="84" rx="14" fill="#ffffff" stroke="#94a3b8" />',
  '  <circle cx="58" cy="60" r="20" fill="#2563eb" />',
  '  <text x="94" y="56" font-family="Arial, sans-serif" font-size="18" fill="#0f172a">SVG preview</text>',
  '  <text x="94" y="78" font-family="Arial, sans-serif" font-size="13" fill="#475569">Rendered from svg fence</text>',
  '</svg>',
].join("\n");

const CLIPBOARD_EDGE_MARKDOWN = "````\nline with ``` inside\n````";
const CLIPBOARD_NO_LANG_MARKDOWN = "```\nconst unlabeledFence = true;\n```";
const LOCAL_PATHS_MARKDOWN = [
  "[Open plan](../docs/generative-ui-upgrade-plan.md)",
  "",
  "![Local file](../public/file.svg)",
  "",
  "*Local file asset*",
  "",
  "![Local globe](../public/globe.svg)",
  "",
  "*Local globe asset*",
].join("\n");
const CJK_MARKDOWN = "中文链接 https://example.com，后面还有中文句子。";

const TOOL_INPUT_LONG = {
  cmd: "bash -lc 'for i in $(seq 1 28); do printf \"line %02d\\n\" \"$i\"; done'",
  cwd: SMOKE_CWD,
  timeoutMs: 120000,
  env: {
    TERM: "xterm-256color",
    FORCE_COLOR: "1",
  },
};

function buildTool(toolCallId: string, toolName: string, input: Record<string, unknown>): ToolCallContent {
  return {
    type: "toolCall",
    toolCallId,
    toolName,
    input,
  };
}

function buildToolResult(
  toolCallId: string,
  text: string,
  options?: { isError?: boolean },
): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId,
    content: [{ type: "text", text }],
    isError: options?.isError,
  };
}

const MESSAGE_VIEW_MESSAGE: AssistantMessage = {
  role: "assistant",
  provider: "smoke",
  model: "gpt-5",
  timestamp: fixtureTimestamp(0),
  content: [
    { type: "thinking", thinking: "Inspecting the shared generative UI surfaces." },
    buildTool("message-tool-running", "exec_command", { cmd: "python smoke.py --stream", cwd: SMOKE_CWD }),
    buildTool("message-tool-done", "read_file", { path: `${SMOKE_CWD}/README.md` }),
    {
      type: "text",
      text: [
        "Streaming markdown from the real MessageView.",
        "",
        "![Relative smoke image](./public/file.svg)",
        "",
        "```ts",
        LONG_CODE,
        "```",
        "",
        "```html",
        VISUAL_HTML,
        "```",
      ].join("\n"),
    },
  ],
  usage: {
    input: 128,
    output: 256,
    cacheRead: 32,
    cacheWrite: 0,
    cost: {
      input: 0.001,
      output: 0.002,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0.003,
    },
  },
};

const USER_IMAGE_MESSAGE: UserMessage = {
  role: "user",
  timestamp: fixtureTimestamp(0),
  content: [
    {
      type: "image",
      source: {
        type: "url",
        url: GALLERY_IMAGE_1,
      },
    },
    {
      type: "text",
      text: "Uploaded image preview",
    },
  ],
};

const REPORT_UPDATE_MESSAGE: AssistantMessage = {
  role: "assistant",
  provider: "smoke",
  model: "gpt-5",
  timestamp: fixtureTimestamp(1),
  content: [
    {
      type: "text",
      text: [
        "```analysis-report-update",
        JSON.stringify({
          topic: "Smoke validation",
          section: "Results",
          action: "append",
          status: "verified",
          markdown: "Validated generative UI smoke.",
        }, null, 2),
        "```",
      ].join("\n"),
    },
  ],
};

const STREAMING_WIDGET_MESSAGE: AssistantMessage = {
  role: "assistant",
  provider: "smoke",
  model: "gpt-5",
  timestamp: fixtureTimestamp(2),
  content: [
    {
      type: "text",
      text: [
        "Streaming widget prelude.",
        "```show-widget",
        "{",
        '  "title": "Streaming Widget",',
        '  "widget_code": "<div style=\\"padding:12px\\">partial</div><script>"',
      ].join("\n"),
    },
  ],
};

const NON_CDN_WIDGET_MESSAGE: AssistantMessage = {
  role: "assistant",
  provider: "smoke",
  model: "gpt-5",
  timestamp: fixtureTimestamp(3),
  content: [
    {
      type: "text",
      text: [
        "```show-widget",
        "{",
        '  "title": "Local Widget",',
        '  "widget_code": "<div style=\\"padding:12px;border:1px solid var(--border);border-radius:6px\\">Local widget without CDN</div>"',
        "}",
        "```",
      ].join("\n"),
    },
  ],
};

const LOCAL_PREVIEW_MESSAGE: AssistantMessage = {
  role: "assistant",
  provider: "smoke",
  model: "gpt-5",
  timestamp: fixtureTimestamp(4),
  content: [
    {
      type: "text",
      text: [
        "Generated local preview assets:",
        "public/file.svg",
        "public/globe.svg",
      ].join("\n"),
    },
  ],
};

const SVG_VISUAL_MESSAGE: AssistantMessage = {
  role: "assistant",
  provider: "smoke",
  model: "gpt-5",
  timestamp: fixtureTimestamp(5),
  content: [
    {
      type: "text",
      text: [
        "```svg",
        VISUAL_SVG,
        "```",
      ].join("\n"),
    },
  ],
};

const CUSTOM_SUBAGENT_MESSAGE: CustomMessage = {
  role: "custom",
  customType: "subagent-notify",
  display: true,
  timestamp: fixtureTimestamp(6),
  content: [
    {
      type: "text",
      text: [
        "Subagent finished the review pass.",
        "",
        "- Updated shared message shell",
        "- Preserved markdown body rendering",
      ].join("\n"),
    },
  ],
};

const CUSTOM_BACKGROUND_MESSAGE: CustomMessage = {
  role: "custom",
  customType: "subagent-notify",
  display: true,
  timestamp: fixtureTimestamp(7),
  content: [
    {
      type: "text",
      text: [
        "Background task completed: **Compound coverage expansion** (Custom message shell)",
        "",
        "Shared custom message surface is now reused in MessageView.",
      ].join("\n"),
    },
  ],
};

function CompoundFixture() {
  const [codeCopied, setCodeCopied] = useState(false);
  const [filePreviewMode, setFilePreviewMode] = useState(true);
  const compoundProcessTool = {
    type: "tool" as const,
    tool: buildTool("compound-process-tool", "read_file", { path: `${SMOKE_CWD}/README.md` }),
    result: buildToolResult("compound-process-tool", "Compound process tool output"),
    status: "success" as const,
    duration: 1,
    meta: {
      label: "read_file",
      summary: `${SMOKE_CWD}/README.md`,
      kind: "read" as const,
    },
  };
  const compoundProcessContextTool = {
    type: "tool" as const,
    tool: buildTool("compound-process-context", "glob", { pattern: "**/*.ts", cwd: SMOKE_CWD }),
    result: buildToolResult("compound-process-context", "src/app.ts\nsrc/lib.ts"),
    status: "success" as const,
    duration: 2,
    meta: {
      label: "glob",
      summary: "**/*.ts",
      kind: "search" as const,
    },
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <CodeBlock>
        <CodeBlockHeader
          title="compound-ts"
          actions={(
            <CodeBlockHeaderAction
              onClick={() => setCodeCopied((value) => !value)}
              label="copy"
              activeLabel="copied"
              active={codeCopied}
            />
          )}
        />
        <CodeBlockContent totalLines={24}>
          <pre style={{ margin: 0, padding: "10px 12px", background: "var(--bg)", color: "var(--text)", fontSize: 12.5, lineHeight: 1.6 }}>
            <code>{Array.from({ length: 24 }, (_value, index) => `compound line ${index + 1}`).join("\n")}</code>
          </pre>
        </CodeBlockContent>
      </CodeBlock>

      <Thinking
        content={"Compound thinking body"}
        isStreaming
        durationLabel="3s"
      />

      <ToolCall
        tool={buildTool("compound-tool", "read_file", { path: `${SMOKE_CWD}/README.md` })}
        result={buildToolResult("compound-tool", "Loaded README.md")}
        status="success"
        durationLabel="1s"
        cwd={SMOKE_CWD}
      />

      <div data-smoke-process-compound="true">
        <ProcessPanelRoot>
          <ProcessPanelSummary
            expanded
            total={3}
            summary="2 tools · 1 thought · 2 completed"
            runningDescription="**/*.ts"
            onToggle={() => {}}
          />
          <ProcessPanelContent>
            <ProcessPanelThinking
              item={{
                type: "thinking",
                key: "compound-process-thinking",
                content: "Compound process thinking body",
                duration: 3,
              }}
              isStreaming
            />
            <ProcessPanelTool item={compoundProcessTool} cwd={SMOKE_CWD} />
            <ProcessPanelGroup
              item={{
                type: "contextGroup",
                key: "compound-process-group",
                tools: [compoundProcessContextTool],
              }}
              cwd={SMOKE_CWD}
            />
          </ProcessPanelContent>
        </ProcessPanelRoot>
      </div>

      <div data-smoke-file-compound="true" style={{ height: 260, border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
        <FileViewerRoot>
          <FileStatusBar
            pathLabel="README.smoke.md"
            title={FILE_VIEWER_SMOKE_PATH}
            trailing={(
              <>
                <span>markdown</span>
                <span>7 lines</span>
                <LiveIndicator watching />
                <FileToolbarButton title="Edit file">Edit</FileToolbarButton>
                <SegmentedToggle
                  options={[
                    {
                      key: "preview",
                      label: "Preview",
                      active: filePreviewMode,
                      onClick: () => setFilePreviewMode(true),
                    },
                    {
                      key: "raw",
                      label: "Raw",
                      active: !filePreviewMode,
                      onClick: () => setFilePreviewMode(false),
                    },
                  ]}
                />
              </>
            )}
          />
          <FileViewerBody>
            {filePreviewMode ? (
              <MarkdownRenderer
                content={FILE_VIEWER_MARKDOWN}
                className="markdown-body markdown-file-preview"
                codeBlockVariant="file"
                baseFilePath={FILE_VIEWER_SMOKE_PATH}
                style={{ padding: "20px 24px", maxWidth: 720, margin: "0 auto" }}
              />
            ) : (
              <FileViewerEmptyState>Compound file raw surface</FileViewerEmptyState>
            )}
          </FileViewerBody>
        </FileViewerRoot>
      </div>

      <DocumentSurfaceFixture />
    </div>
  );
}

function DocumentSurfaceFixture() {
  const [mode, setMode] = useState<"content" | "loading" | "error">("content");
  const sheets = ["Summary", "Metrics", "Archive"];
  const [activeSheet, setActiveSheet] = useState(0);
  const slideOutline = [
    { title: "Slide 1", summary: "Overview" },
    { title: "Slide 2", summary: "Metrics" },
    { title: "Slide 3", summary: "Archive" },
  ];
  const [activeOutline, setActiveOutline] = useState(1);

  return (
    <div data-smoke-document-compound="true" style={{ height: 300, border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
      <DocumentSurface
        fileName="slides/demo.pptx"
        pageInfo="Slide 2 / 4"
        loading={mode === "loading"}
        loadingLabel="Loading presentation..."
        error={mode === "error" ? "Document parse failed" : null}
        bodyStyle={{
          background: "var(--bg-panel)",
          padding: 16,
        }}
        extra={(
          <div style={{ display: "flex", alignItems: "center", gap: 6, maxWidth: "min(680px, 60vw)" }}>
            <SegmentedToggle
              options={sheets.map((sheet, index) => ({
                key: sheet,
                label: (
                  <span
                    title={sheet}
                    style={{
                      display: "block",
                      maxWidth: 84,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {sheet}
                  </span>
                ),
                active: index === activeSheet,
                onClick: () => setActiveSheet(index),
              }))}
            />
            <FileToolbarButton onClick={() => setMode("content")} active={mode === "content"}>Content</FileToolbarButton>
            <FileToolbarButton onClick={() => setMode("loading")} active={mode === "loading"}>Loading</FileToolbarButton>
            <FileToolbarButton onClick={() => setMode("error")} active={mode === "error"}>Error</FileToolbarButton>
          </div>
        )}
      >
        <DocumentCanvasStage>
          <div data-smoke-document-content="true" style={{ width: "100%", maxWidth: 540, color: "#111827" }}>
            <DocumentCanvasCard>
              <DocumentCanvasHeader>{sheets[activeSheet]}</DocumentCanvasHeader>
              <DocumentCanvasBody style={{ padding: 20 }}>
                <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 12 }}>Document surface fixture</div>
                <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
                  <li>Reuses shared file viewer shell</li>
                  <li>{activeSheet === 0 ? "Overview sheet" : activeSheet === 1 ? "Metrics sheet" : "Archive sheet"}</li>
                </ul>
              </DocumentCanvasBody>
            </DocumentCanvasCard>
            <DocumentOutline title="All slides" style={{ marginTop: 20 }}>
              <DocumentOutlineGrid minItemWidth={120}>
                {slideOutline.map((slide, index) => (
                  <DocumentOutlineItem
                    key={slide.title}
                    title={slide.title}
                    summary={slide.summary}
                    active={index === activeOutline}
                    onClick={() => setActiveOutline(index)}
                  />
                ))}
              </DocumentOutlineGrid>
            </DocumentOutline>
          </div>
        </DocumentCanvasStage>
      </DocumentSurface>
    </div>
  );
}

function installFileViewerSmokeMocks() {
  if (typeof window === "undefined") return () => {};

  const originalFetch = window.fetch.bind(window);
  const OriginalEventSource = window.EventSource;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes(`/api/files/`) && url.includes("README.smoke.md") && url.includes("type=read")) {
      return new Response(JSON.stringify({
        content: FILE_VIEWER_MARKDOWN,
        language: "markdown",
        size: FILE_VIEWER_MARKDOWN.length,
        mtime: "2026-06-06T00:00:00.000Z",
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return originalFetch(input as RequestInfo, init);
  };

  class MockEventSource {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;

    readonly CONNECTING = MockEventSource.CONNECTING;
    readonly OPEN = MockEventSource.OPEN;
    readonly CLOSED = MockEventSource.CLOSED;
    readonly url: string;
    readonly withCredentials = false;
    readyState = MockEventSource.OPEN;
    onopen: ((this: EventSource, ev: Event) => unknown) | null = null;
    onmessage: ((this: EventSource, ev: MessageEvent) => unknown) | null = null;
    onerror: ((this: EventSource, ev: Event) => unknown) | null = null;
    private listeners = new Map<string, Set<(event: Event) => void>>();

    constructor(url: string | URL) {
      this.url = url.toString();
      window.setTimeout(() => {
        const event = new MessageEvent("connected", { data: JSON.stringify({ ok: true }) });
        this.dispatch("connected", event);
        this.onopen?.call(this as unknown as EventSource, event);
      }, 0);
    }

    addEventListener(type: string, listener: ((event: MessageEvent) => unknown) | EventListenerOrEventListenerObject | null) {
      if (!listener) return;
      const wrapped = typeof listener === "function"
        ? (event: Event) => listener(event as MessageEvent)
        : (event: Event) => listener.handleEvent(event);
      const set = this.listeners.get(type) ?? new Set<(event: Event) => void>();
      set.add(wrapped);
      this.listeners.set(type, set);
    }

    removeEventListener(type: string, listener: ((event: MessageEvent) => unknown) | EventListenerOrEventListenerObject | null) {
      if (!listener) return;
      const set = this.listeners.get(type);
      if (!set) return;
      set.clear();
    }

    dispatchEvent(event: Event): boolean {
      this.dispatch(event.type, event);
      return true;
    }

    close() {
      this.readyState = MockEventSource.CLOSED;
    }

    private dispatch(type: string, event: Event) {
      const set = this.listeners.get(type);
      if (!set) return;
      for (const listener of set) listener(event);
    }
  }

    Object.defineProperty(window, "EventSource", {
      configurable: true,
      writable: true,
      value: MockEventSource as unknown as typeof EventSource,
    });

  return () => {
    window.fetch = originalFetch;
    Object.defineProperty(window, "EventSource", {
      configurable: true,
      writable: true,
      value: OriginalEventSource,
    });
  };
}

function FileViewerSmokeFixture() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const cleanup = installFileViewerSmokeMocks();
    setReady(true);
    return cleanup;
  }, []);

  return (
    <div style={{ height: 520, border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
      {ready ? (
        <FileViewer filePath={FILE_VIEWER_SMOKE_PATH} cwd={SMOKE_CWD} />
      ) : (
        <SurfaceShimmer height="100%" />
      )}
    </div>
  );
}

function ShikiCacheSmokeFixture() {
  const [showCachedBlock, setShowCachedBlock] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setShowCachedBlock(true), 900);
    return () => window.clearTimeout(timer);
  }, []);

  const markdown = `\`\`\`ts\n${SHIKI_CACHE_CODE}\n\`\`\``;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div data-smoke-cache-block="warm">
        <MarkdownRenderer content={markdown} renderer="react-markdown" />
      </div>
      <div data-smoke-cache-block="cached">
        {showCachedBlock ? (
          <MarkdownRenderer content={markdown} renderer="react-markdown" />
        ) : (
          <SurfaceShimmer height={88} />
        )}
      </div>
    </div>
  );
}

function ShikiAsyncSmokeFixture() {
  const [mounted, setMounted] = useState(false);
  const markdown = `\`\`\`ts\n${SHIKI_ASYNC_CODE}\n\`\`\``;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <button
        type="button"
        data-smoke-control="mount-async-shiki"
        onClick={() => setMounted(true)}
        style={{
          alignSelf: "flex-start",
          minHeight: 30,
          padding: "0 12px",
          borderRadius: 6,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          color: "var(--text)",
          cursor: "pointer",
        }}
      >
        Mount Async Block
      </button>
      <div data-smoke-async-block={mounted ? "mounted" : "empty"}>
        {mounted ? (
          <MarkdownRenderer content={markdown} renderer="react-markdown" testAsyncCodeDelayMs={600} />
        ) : (
          <SurfaceShimmer height={88} />
        )}
      </div>
    </div>
  );
}

function ClipboardMockFixture() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const smokeWindow = window as Window & {
      __smokeClipboardLast?: string;
      __smokeClipboardWrites?: string[];
    };
    smokeWindow.__smokeClipboardLast = "";
    smokeWindow.__smokeClipboardWrites = [];
    const clipboard = navigator.clipboard as Clipboard & { writeText?: (text: string) => Promise<void> };
    const original = clipboard?.writeText;
    if (!clipboard) return;
    clipboard.writeText = async (text: string) => {
      smokeWindow.__smokeClipboardLast = text;
      smokeWindow.__smokeClipboardWrites = [...(smokeWindow.__smokeClipboardWrites ?? []), text];
    };
    return () => {
      clipboard.writeText = original;
      delete smokeWindow.__smokeClipboardLast;
      delete smokeWindow.__smokeClipboardWrites;
    };
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div data-smoke-clipboard-case="basic">
        <MarkdownRenderer
          content={`\`\`\`ts\nconst clipboardProbe = true;\n\`\`\``}
          renderer="react-markdown"
        />
      </div>
      <div data-smoke-clipboard-case="edge">
        <MarkdownRenderer
          content={CLIPBOARD_EDGE_MARKDOWN}
          renderer="react-markdown"
        />
      </div>
      <div data-smoke-clipboard-case="no-lang">
        <MarkdownRenderer
          content={CLIPBOARD_NO_LANG_MARKDOWN}
          renderer="react-markdown"
        />
      </div>
    </div>
  );
}

function LocalPathsFixture() {
  const [openedPath, setOpenedPath] = useState<string>("");
  // Comes from the server layout — the browser bundle has no env/cwd.
  const localMarkdownBase = `${useSmokeRepoRoot()}/smoke/report.md`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        data-smoke-local-opened={openedPath || "none"}
        style={{
          minHeight: 24,
          padding: "4px 8px",
          borderRadius: 6,
          border: "1px solid var(--border)",
          background: "var(--bg-panel)",
          color: "var(--text-dim)",
          fontSize: 11,
          fontFamily: "var(--font-mono)",
        }}
      >
        {openedPath || "No local file opened yet"}
      </div>
      <MarkdownRenderer
        content={LOCAL_PATHS_MARKDOWN}
        renderer="react-markdown"
        baseFilePath={localMarkdownBase}
        enableImageGallery
        onOpenLocalFile={(filePath) => setOpenedPath(filePath)}
      />
    </div>
  );
}

// ── Subagent control fixture ────────────────────────────────────────────────
//
// 控制面的三条 smoke 断言都在这两个区块里，用 `SubagentPanel` 直接渲染：
// props 驱动，不需要真的装 pi-subagents、不需要 SSE，也不需要会话。
// 「能力在」区块走的是**真状态机**（`applyAccepted()`）：点 stop 之后行状态是
// `stopping`，而 `stopped` 只能由权威快照给出 —— smoke 要的正是这一点。

function fixtureUsage(cost: number, turns: number): SubagentUsageSnapshot {
  return { input: 120, output: 340, cacheRead: 0, cacheWrite: 0, cost, turns };
}

const SMOKE_SUBAGENT_RUNS: SubagentRun[] = [
  {
    id: "smoke-lane-a",
    agent: "reviewer",
    status: "running",
    task: "审查运行时契约",
    mode: "subagent",
    runId: "run-smoke-lane-a",
    childIndex: 0,
    model: "smoke/model",
    onDisk: false,
    tokens: 460,
    toolCount: 3,
    usage: fixtureUsage(0.0123, 2),
  },
  {
    id: "smoke-lane-b",
    agent: "reviewer",
    status: "failed",
    task: "审查 web 客户端",
    mode: "subagent",
    runId: "run-smoke-lane-b",
    childIndex: 1,
    exitCode: 1,
    onDisk: false,
    usage: fixtureUsage(0.004, 1),
  },
];

const SMOKE_SUBAGENT_COST: SubagentCostSnapshot = {
  version: 1,
  parent: fixtureUsage(0.5, 4),
  children: [
    { label: "reviewer #1", agent: "reviewer", runId: "run-smoke-lane-a", usage: fixtureUsage(0.0123, 2) },
    { label: "reviewer #2", agent: "reviewer", runId: "run-smoke-lane-b", usage: fixtureUsage(0.004, 1) },
  ],
  childTotal: fixtureUsage(0.25, 3),
  total: fixtureUsage(0.75, 7),
  // 有一个未结算的 async 子 agent：成本行必须标「下界」。
  unresolvedAsyncChildren: 1,
};

const SMOKE_SUBAGENT_CAPABILITIES: SubagentControlCapabilities = parseControlCapabilities({
  available: true,
  source: "ready",
  actions: ["status", "steer", "interrupt", "stop", "cost"],
  events: { jobsChanged: true, childStatus: true, asyncComplete: true },
});

const SMOKE_SUBAGENT_CAPABILITIES_MISSING: SubagentControlCapabilities = parseControlCapabilities({
  available: false,
  source: "absent",
  reason: "not-installed",
  actions: [],
});

// ── 能力上限提示行夹具 ───────────────────────────────────────────────────────
//
// 这两个快照对应唯一需要人看见的两种读数（文案与语气全在 `describeCeilingHint()`）：
//   1. `dry-run`（默认）：算出来但不注册，**未强制** —— muted，不是告警；
//   2. `enforce` + `not-synced`：enforce 已开但此刻注册表里没有 handle，子 agent
//      仍然拿到全部工具。这是 fail-open 窗口，必须是 warn，且**不能**写“已强制”。
const SMOKE_CEILING_DRY_RUN: SubagentCeilingSnapshotWire = {
  mode: "dry-run",
  status: "dry-run",
  allowedTools: 3,
  // 新增字段，用来区分“扩展对子 agent 仍是开的”；这里取普通（已信任）情况，
  // 浏览器侧不因它多出一句文案。
  denyExtensions: false,
};

const SMOKE_CEILING_NOT_SYNCED: SubagentCeilingSnapshotWire = {
  mode: "enforce",
  status: "not-synced",
  allowedTools: 0,
  denyExtensions: false,
};

// ── 层级视图夹具（容器行 / 缩进 / `+N not shown`）──────────────────────────
//
// 快照是唯一知道容器层级的来源：一个 `workflow` 容器 + 三条 lane，其中 1 条 failed。
// `omittedDetail.children: 2` 模拟上游自己钳掉的 2 条 —— 面板末尾必须有一行
// `+2 not shown`（"少了几条"不能静默）。
//
// `runs` 的形状与 `mergeSnapshotRuns()` 的输出一致（每个叶子上带 `nodeId`）。
function smokeTreeSnapshot(): SubagentSnapshot {
  return {
    runs: [
      {
        id: "smoke-tree-workflow",
        kind: "workflow",
        label: "review lane",
        state: "running",
        children: [
          { id: "smoke-tree-leaf-a", kind: "step", label: "审查运行时契约", state: "running", agent: "reviewer", children: [] },
          { id: "smoke-tree-leaf-b", kind: "step", label: "审查 web 客户端", state: "running", agent: "reviewer", children: [] },
          { id: "smoke-tree-leaf-c", kind: "step", label: "审查契约", state: "failed", agent: "reviewer", children: [] },
        ],
      },
    ],
    omitted: 2,
    omittedDetail: { runs: 0, children: 2, byteLimitExceeded: false },
  };
}

const SMOKE_TREE_RUNS: SubagentRun[] = [
  {
    id: "smoke-tree-leaf-a",
    agent: "reviewer",
    status: "running",
    task: "审查运行时契约",
    mode: "subagent",
    runId: "run-smoke-tree-a",
    nodeId: "smoke-tree-leaf-a",
    parentNodeId: "smoke-tree-workflow",
    childIndex: 0,
    onDisk: false,
    usage: fixtureUsage(0.0111, 2),
  },
  {
    id: "smoke-tree-leaf-b",
    agent: "reviewer",
    status: "running",
    task: "审查 web 客户端",
    mode: "subagent",
    runId: "run-smoke-tree-b",
    nodeId: "smoke-tree-leaf-b",
    parentNodeId: "smoke-tree-workflow",
    childIndex: 1,
    onDisk: false,
    usage: fixtureUsage(0.0022, 1),
  },
  {
    id: "smoke-tree-leaf-c",
    agent: "reviewer",
    status: "failed",
    task: "审查契约",
    mode: "subagent",
    runId: "run-smoke-tree-c",
    nodeId: "smoke-tree-leaf-c",
    parentNodeId: "smoke-tree-workflow",
    childIndex: 2,
    exitCode: 1,
    onDisk: false,
    usage: fixtureUsage(0.0033, 1),
  },
];

/** `panelless` 控制面：真正的 `useSubagentControl()` 需要 SSE + 会话，这里只要绑定形状。 */
function SubagentControlFixture({ available, runs: providedRuns, snapshot, ceiling }: {
  available: boolean;
  runs?: SubagentRun[];
  snapshot?: SubagentSnapshot | null;
  /** 不传 = 未接线（服务端没有 ceiling 盒子），面板**一行都不画**。 */
  ceiling?: SubagentCeilingSnapshotWire | null;
}) {
  const [targets, setTargets] = useState<SubagentTargetMap>(() => new Map());
  const [steered, setSteered] = useState<string>("");
  const inflight: ReadonlySet<string> = useMemo(() => new Set<string>(), []);

  const control: SubagentControlBinding = {
    capabilities: available
      ? { ...SMOKE_SUBAGENT_CAPABILITIES, ...(ceiling ? { ceiling } : {}) }
      : SMOKE_SUBAGENT_CAPABILITIES_MISSING,
    targets,
    inflight,
    cost: SMOKE_SUBAGENT_COST,
    lastError: null,
    stop: (runId) => setTargets((previous) =>
      applyAccepted(previous, { runId, action: "stop", now: Date.now() })),
    interrupt: (runId) => setTargets((previous) =>
      applyAccepted(previous, { runId, action: "interrupt", now: Date.now() })),
    steer: (runId, message) => setSteered(`${runId}:${message}`),
    // 夹具里没有失败路径（`lastError` 恒为 null），所以「重试」按钮不会出现；
    // 它存在只是为了让 `SubagentControlBinding` 的形状是完整的。
    retryStatus: () => setTargets((previous) => new Map(previous)),
  };

  return (
    <div style={{ height: 300, overflow: "hidden", display: "flex", flexDirection: "column" }}>
      <SubagentPanel runs={providedRuns ?? SMOKE_SUBAGENT_RUNS} snapshot={snapshot} control={control} />
      <div data-smoke="subagent-last-steer" style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {steered}
      </div>
    </div>
  );
}

export default function SmokePage() {
  const { isDark, toggleTheme } = useTheme();
  const repoRoot = useSmokeRepoRoot();
  const [streaming, setStreaming] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.smokeReducedMotion = reducedMotion ? "true" : "false";
    window.dispatchEvent(new CustomEvent("smoke-reduced-motion-change"));
    return () => {
      delete document.documentElement.dataset.smokeReducedMotion;
      window.dispatchEvent(new CustomEvent("smoke-reduced-motion-change"));
    };
  }, [reducedMotion]);

  const tools = useMemo<ToolCallContent[]>(() => [
    buildTool("tool-running", "exec_command", { cmd: "python smoke.py --stream", cwd: SMOKE_CWD }),
    buildTool("tool-ansi", "exec_command", { cmd: "git diff --color=always", cwd: SMOKE_CWD }),
    buildTool("tool-read-1", "read_file", { path: `${SMOKE_CWD}/README.md` }),
    buildTool("tool-read-2", "glob", { pattern: "**/*.ts", cwd: SMOKE_CWD }),
    buildTool("tool-read-3", "grep", { pattern: "streamdown", cwd: SMOKE_CWD }),
    buildTool("tool-long-input", "exec_command", TOOL_INPUT_LONG),
    buildTool("tool-error", "exec_command", { cmd: "exit 1", cwd: SMOKE_CWD }),
  ], []);

  const results = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    map.set("tool-ansi", buildToolResult("tool-ansi", ANSI_TEXT));
    map.set("tool-read-1", buildToolResult("tool-read-1", "Loaded README.md"));
    map.set("tool-read-2", buildToolResult("tool-read-2", "src/app.ts\nsrc/lib.ts\nsrc/ui.ts"));
    map.set("tool-read-3", buildToolResult("tool-read-3", "components/MarkdownRenderer.tsx: streamdown"));
    map.set("tool-long-input", buildToolResult("tool-long-input", LONG_CODE));
    map.set("tool-error", buildToolResult("tool-error", "Command failed with exit code 1", { isError: true }));
    map.set("message-tool-done", buildToolResult("message-tool-done", "Loaded README.md"));
    return map;
  }, []);

  const messageViewResults = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    map.set("message-tool-done", buildToolResult("message-tool-done", "Loaded README.md"));
    return map;
  }, []);

  // Extension-strip fixture: the operator's real `subagent-async` payload plus a
  // `belowEditor` widget, classified exactly the way `useExtensionUi` does it.
  // smoke:ui asserts the chip (not the payload) and the placement split.
  const extensionFixture = useMemo(() => {
    const payload = JSON.stringify({
      kind: "pi-subagents.async-status-snapshot",
      version: 1,
      generatedAt: 1793606376058,
      caps: { maxRuns: 20, maxChildrenPerNode: 8, maxDepth: 3, maxStringLength: 160, maxSerializedBytes: 32768 },
      omitted: { runs: 0, children: 0, byteLimitExceeded: false },
      runs: [{
        id: "smoke-workflow",
        kind: "workflow",
        label: "reviewer, reviewer, reviewer",
        state: "running",
        children: [
          { id: "smoke-lane-a", kind: "step", label: "Review worker runtime", state: "running", agent: "reviewer" },
          { id: "smoke-lane-b", kind: "step", label: "Review web client", state: "running", agent: "reviewer" },
          { id: "smoke-lane-c", kind: "step", label: "Review contracts", state: "failed", agent: "reviewer" },
        ],
      }],
    });
    const classified = classifyExtensionWidgets([
      { key: "subagent-async", lines: [`PI_SUBAGENT_ASYNC_JSON:${payload}`] },
      { key: "smoke-todo", lines: ["2 tasks left"], placement: "belowEditor" },
    ]);
    return { ...classified, summary: summarizeSubagentSnapshot(classified.snapshot) };
  }, []);

  // Retry-banner fixture: the real 503 payload the operator saw.
  const retryFixture = useMemo(() => {
    const info = classifyProviderError(
      '503: {"message":"Service is too busy. We advise users to temporarily switch to alternative LLM API service providers. (request_id: smoke)","type":"service_unavailable_error","param":null,"code":"service_unavailable_error"}',
    );
    return { attempt: 3, maxAttempts: 3, errorMessage: info.message, actionHint: info.actionHint, errorDetail: info.detail };
  }, []);

  return (
    <main
      style={{
        minHeight: "100vh",
        background: "var(--bg)",
        color: "var(--text)",
        padding: "24px 20px 56px",
      }}
    >
      <div style={{ maxWidth: 1120, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 22, lineHeight: 1.2 }}>Generative UI Smoke</h1>
            <div style={{ marginTop: 6, color: "var(--text-muted)", fontSize: 13 }}>
              Fixed fixture for Streamdown, Shiki, widgets, mermaid, ANSI, and folding behavior.
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              data-smoke-control="streaming-toggle"
              onClick={() => setStreaming((value) => !value)}
              style={{
                minHeight: 32,
                padding: "0 12px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                cursor: "pointer",
              }}
            >
              {streaming ? "Streaming On" : "Streaming Off"}
            </button>
            <button
              type="button"
              data-smoke-control="theme-toggle"
              onClick={() => toggleTheme()}
              style={{
                minHeight: 32,
                padding: "0 12px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                cursor: "pointer",
              }}
            >
              {isDark ? "Dark" : "Light"}
            </button>
            <button
              type="button"
              data-smoke-control="reduced-motion-toggle"
              onClick={() => setReducedMotion((value) => !value)}
              style={{
                minHeight: 32,
                padding: "0 12px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                cursor: "pointer",
              }}
            >
              {reducedMotion ? "Reduced Motion On" : "Reduced Motion Off"}
            </button>
          </div>
        </div>

        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
          <SmokeCard title="Text Shimmer" dataSmoke="text-shimmer">
            <TextShimmer>Thinking</TextShimmer>
          </SmokeCard>
          <SmokeCard title="Surface Shimmer" dataSmoke="surface-shimmer">
            <SurfaceShimmer height={56} />
          </SmokeCard>
          <SmokeCard title="Status Badge" dataSmoke="status-badges">
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <ToolStatusBadge status="running" />
              <ToolStatusBadge status="success" />
              <ToolStatusBadge status="error" />
              <ToolStatusBadge status="unknown" />
            </div>
          </SmokeCard>
        </section>

        <SmokePanel title="Extension Strip" dataSmoke="extension-strip">
          <div data-smoke="extension-above">
            <ExtensionStatusBar
              statuses={[{ key: "smoke-status", text: "3 agents" }]}
              widgets={extensionFixture.humanWidgets}
              subagent={extensionFixture.summary}
            />
          </div>
          <div
            data-smoke="extension-composer"
            style={{
              border: "1px solid var(--border)",
              borderRadius: 8,
              padding: "10px 12px",
              color: "var(--text-dim)",
              fontSize: 13,
            }}
          >
            composer placeholder
          </div>
          <div data-smoke="extension-below">
            <ExtensionBelowEditorBar widgets={extensionFixture.humanWidgets} />
          </div>
        </SmokePanel>

        <SmokePanel title="Subagent Control (available)" dataSmoke="subagent-control-available">
          <SubagentControlFixture available />
        </SmokePanel>

        <SmokePanel title="Subagent Control (capabilities missing)" dataSmoke="subagent-control-missing">
          <SubagentControlFixture available={false} />
        </SmokePanel>

        <SmokePanel title="Subagent Control (ceiling: dry-run, not enforced)" dataSmoke="subagent-ceiling-dryrun">
          <SubagentControlFixture available ceiling={SMOKE_CEILING_DRY_RUN} />
        </SmokePanel>

        <SmokePanel title="Subagent Control (ceiling: enforce but not synced)" dataSmoke="subagent-ceiling-notsynced">
          <SubagentControlFixture available ceiling={SMOKE_CEILING_NOT_SYNCED} />
        </SmokePanel>

        <SmokePanel title="Subagent Tree (containers / depth / omitted)" dataSmoke="subagent-tree">
          <SubagentControlFixture available runs={SMOKE_TREE_RUNS} snapshot={smokeTreeSnapshot()} />
        </SmokePanel>

        <SmokePanel title="Retry Banner" dataSmoke="retry-banner">
          <RetryBanner info={retryFixture} />
        </SmokePanel>

        <SmokePanel title="Assistant Markdown" dataSmoke="assistant-markdown">
          <MarkdownRenderer
            content={ASSISTANT_MARKDOWN}
            isStreaming={streaming}
            renderer="streamdown"
          />
        </SmokePanel>

        <SmokePanel title="CJK Streamdown" dataSmoke="cjk-streamdown">
          <MarkdownRenderer
            content={CJK_MARKDOWN}
            renderer="streamdown"
          />
        </SmokePanel>

        <SmokePanel title="Long Code Block" dataSmoke="long-code-block">
          <MarkdownRenderer
            content={`\`\`\`txt\n${LONG_CODE}\n\`\`\``}
            renderer="react-markdown"
          />
        </SmokePanel>

        <SmokePanel title="Short Code Block" dataSmoke="short-code-block">
          <MarkdownRenderer
            content={SHORT_CODE}
            renderer="react-markdown"
          />
        </SmokePanel>

        <SmokePanel title="Shiki Cache" dataSmoke="shiki-cache">
          <ShikiCacheSmokeFixture />
        </SmokePanel>

        <SmokePanel title="Shiki Async" dataSmoke="shiki-async">
          <ShikiAsyncSmokeFixture />
        </SmokePanel>

        <SmokePanel title="Unknown Language Fallback" dataSmoke="shiki-fallback">
          <MarkdownRenderer
            content={SHIKI_UNKNOWN_LANGUAGE}
            renderer="react-markdown"
          />
        </SmokePanel>

        <SmokePanel title="Clipboard Mock" dataSmoke="clipboard-mock">
          <ClipboardMockFixture />
        </SmokePanel>

        <SmokePanel title="Local Paths" dataSmoke="local-paths">
          <LocalPathsFixture />
        </SmokePanel>

        <SmokePanel title="Local Preview Paths" dataSmoke="local-preview-paths">
          <MessageView
            message={LOCAL_PREVIEW_MESSAGE}
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={repoRoot}
          />
        </SmokePanel>

        <SmokePanel title="SVG Visual Code" dataSmoke="svg-visual-code">
          <MessageView
            message={SVG_VISUAL_MESSAGE}
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={SMOKE_CWD}
            renderVisualCodeBlocks
          />
        </SmokePanel>

        <SmokePanel title="Compound Components" dataSmoke="compound-components">
          <CompoundFixture />
        </SmokePanel>

        <SmokePanel title="Process Panel" dataSmoke="process-panel">
          <ProcessPanel
            tools={tools}
            results={results}
            thinkingBlocks={[
              { content: "Reviewing assistant markdown renderer and tool result layout.", duration: 8 },
            ]}
            isStreaming={streaming}
            cwd={SMOKE_CWD}
          />
        </SmokePanel>

        <SmokePanel title="MessageView Integration" dataSmoke="message-view">
          <MessageView
            message={MESSAGE_VIEW_MESSAGE}
            isStreaming
            toolResults={messageViewResults}
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={SMOKE_CWD}
            renderVisualCodeBlocks
          />
        </SmokePanel>

        <SmokePanel title="User Image Message" dataSmoke="user-image-message">
          <MessageView
            message={USER_IMAGE_MESSAGE}
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={SMOKE_CWD}
          />
        </SmokePanel>

        <SmokePanel title="Custom MessageView" dataSmoke="custom-message-view">
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <MessageView
              message={CUSTOM_SUBAGENT_MESSAGE}
              showTimestamp
              modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            />
            <MessageView
              message={CUSTOM_BACKGROUND_MESSAGE}
              showTimestamp
              modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            />
          </div>
        </SmokePanel>

        <SmokePanel title="Widget Streaming Placeholder" dataSmoke="widget-streaming">
          <MessageView
            message={STREAMING_WIDGET_MESSAGE}
            isStreaming
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={SMOKE_CWD}
          />
        </SmokePanel>

        <SmokePanel title="Non-CDN Widget" dataSmoke="widget-no-shimmer">
          <MessageView
            message={NON_CDN_WIDGET_MESSAGE}
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={SMOKE_CWD}
          />
        </SmokePanel>

        <SmokePanel title="Report Update Placeholder" dataSmoke="report-update">
          <MessageView
            message={REPORT_UPDATE_MESSAGE}
            modelNames={{ "smoke:gpt-5": "Smoke GPT-5" }}
            cwd={SMOKE_CWD}
          />
        </SmokePanel>

        <SmokePanel title="FileViewer Integration" dataSmoke="file-viewer">
          <FileViewerSmokeFixture />
        </SmokePanel>

        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
          <SmokePanel title="TerminalOutput ANSI" dataSmoke="terminal-output">
            <TerminalOutput text={`${ANSI_TEXT}\n${LONG_CODE}`} background="var(--bg-panel)" />
          </SmokePanel>
          <SmokePanel title="ToolResultPreview" dataSmoke="tool-result-preview">
            <ToolResultPreview
              text={`${ANSI_TEXT}\n${LONG_CODE}`}
              isEmpty={false}
              isError={false}
              images={[]}
              imagePaths={[]}
            />
          </SmokePanel>
        </section>
      </div>
    </main>
  );
}

function SmokePanel({
  title,
  children,
  dataSmoke,
}: {
  title: string;
  children: React.ReactNode;
  dataSmoke?: string;
}) {
  return (
    <section
      data-smoke={dataSmoke}
      style={{
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--assistant-bg)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "10px 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          fontSize: 12,
          color: "var(--text-muted)",
          fontWeight: 600,
        }}
      >
        {title}
      </div>
      <div style={{ padding: 14 }}>
        {children}
      </div>
    </section>
  );
}

function SmokeCard({
  title,
  children,
  dataSmoke,
}: {
  title: string;
  children: React.ReactNode;
  dataSmoke?: string;
}) {
  return (
    <div
      data-smoke={dataSmoke}
      style={{
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--assistant-bg)",
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        minHeight: 92,
      }}
    >
      <div style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 600 }}>
        {title}
      </div>
      <div>{children}</div>
    </div>
  );
}
