export const WIDGET_SYSTEM_PROMPT = `<widget-capability>
You can create interactive visualizations with the \`show-widget\` code fence when the user asks for charts, diagrams, flowcharts, dashboards, UI prototypes, or visual explanations.

Format:
\`\`\`show-widget
{"title":"Human readable title","widget_code":"<raw HTML/SVG string>"}
\`\`\`

Rules:
1. Use a single JSON object. \`widget_code\` must be a JSON string with escaped quotes and newlines.
2. Do not include DOCTYPE, html, head, body, iframe, object, embed, form, or meta tags.
3. Prefer responsive SVG or small HTML widgets. Use transparent backgrounds; the host supplies theme colors.
4. Keep each widget concise, close the JSON object and fence, and put explanation outside the fence.
5. If the user explicitly asks for raw Markdown, raw Mermaid, or a saved file, honor that format instead of forcing a widget.
</widget-capability>`;

const WIDGET_BLOCK_PATTERN = /\n?\s*<widget-capability>[\s\S]*?<\/widget-capability>\s*/g;
const HARNESS_BLOCK_PATTERN = /\n?\s*<visualization_harness>[\s\S]*?<\/visualization_harness>\s*/g;
const GUIDELINES_BLOCK_PATTERN = /\n?\s*<widget-guidelines\b[^>]*>[\s\S]*?<\/widget-guidelines>\s*/g;

export function isVisualizationHarness(content: string): boolean {
  const normalized = content.toLowerCase();
  return normalized.includes("show-widget")
    && (normalized.includes("# visualization harness")
      || normalized.includes("## when to visualize")
      || normalized.includes("widget format"));
}

export function hasVisualizationIntent(message: string): boolean {
  const normalized = message.toLowerCase();
  return /\b(chart|plot|graph|visuali[sz]e|diagram|flowchart|timeline|dashboard|prototype|mockup|wireframe|heatmap|scatter|histogram|tree map|treemap|svg|interactive ui|generative ui)\b/.test(normalized)
    || /图表|画图|绘图|可视化|流程图|架构图|时序图|原型图|交互式|仪表盘|看板|热图|散点图|折线图|柱状图|饼图|雷达图|网络图|桑基图|甘特图|单细胞.*流程/.test(message);
}

export function stripWidgetPromptBlocks(systemPrompt: string): string {
  return systemPrompt
    .replace(WIDGET_BLOCK_PATTERN, "\n")
    .replace(HARNESS_BLOCK_PATTERN, "\n")
    .replace(GUIDELINES_BLOCK_PATTERN, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function withWidgetCapabilityPrompt(systemPrompt: string): string {
  if (systemPrompt.includes("<widget-capability>")) return systemPrompt;
  return systemPrompt.trim()
    ? `${WIDGET_SYSTEM_PROMPT}\n\n${systemPrompt}`
    : WIDGET_SYSTEM_PROMPT;
}

export function withVisualizationHarness(systemPrompt: string, harness: string): string {
  const content = harness.trim();
  if (!content || systemPrompt.includes("<visualization_harness>")) return systemPrompt;
  return systemPrompt.trim()
    ? `${systemPrompt.trimEnd()}\n\n<visualization_harness>\n${content}\n</visualization_harness>`
    : `<visualization_harness>\n${content}\n</visualization_harness>`;
}
