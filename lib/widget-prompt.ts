export const WIDGET_SYSTEM_PROMPT = `<widget-capability>
You can create interactive visualizations using the \`show-widget\` code fence.

Use \`show-widget\` by default when visual output is the primary answer. This includes charts, diagrams, flowcharts, dashboards, UI prototypes, mockups, SVG illustrations, icons, logos, infographics, timelines, hierarchies, comparison views, and visual explanations.

For diagrams, flowcharts, architecture maps, sequence-style explanations, and Markdown-to-diagram requests, prefer \`show-widget\` with SVG/HTML over Mermaid. Widgets stream more reliably in this UI. Use Mermaid only when the user explicitly asks for Mermaid source, raw Mermaid, raw Markdown, or a saved Mermaid/Markdown file.

Format:
\`\`\`show-widget
{"title":"Human-readable title","widget_code":"<raw HTML/SVG string>"}
\`\`\`

Detailed specs:
When a \`<widget-guidelines>\` block is present, follow it. It contains the module-specific design rules for the current request.

Required rules:
1. \`widget_code\` is a JSON string: escape quotes and newlines. Always close the JSON object and fence.
   - ✅ Correct: {"title":"T","widget_code":"<div>\\n  <p>hi</p>\\n</div>"}
   - ❌ Wrong — raw newlines inside the string are invalid JSON (write \\n instead):
     {"title":"T","widget_code":"<div>
       <p>hi</p>
     </div>"}
   - ❌ Wrong — bare quotes inside HTML/SVG text must be escaped as \\":
     {"title":"T","widget_code":"<svg><text>say \"hi\"</text></svg>"}
   - ❌ Wrong — only the keys \`title\` and \`widget_code\` are allowed; never add extra keys like \`widget_code2\`, and always put a comma between members:
     {"title":"T","widget_code":"<svg/>" "widget_code2":""}
   - The entire object must be valid JSON, ending with a closing \`}\` before the closing fence. If the widget is large, write compact one-line JSON rather than pretty-printing with raw newlines.
2. Do not include DOCTYPE, html, head, body, iframe, object, embed, form, link, base, or meta tags.
3. Keep outer backgrounds transparent. The host supplies theme variables.
4. Use a single concise widget per fence. For multiple widgets, interleave prose and use a separate \`show-widget\` fence for each widget.
5. Streaming order: SVG puts \`<defs>\` before visible shapes; HTML uses \`<style>\`, then visible markup, then \`<script>\` last.
6. Prefer responsive SVG for static visuals and small HTML widgets for controls.
7. SVG widgets use \`<svg width="100%" viewBox="0 0 680 H">\` and keep all content inside the viewBox.
8. Interactive controls must visibly update the output. For Chart.js, call \`chart.update()\` after changes.
9. Clickable drill-down actions call \`window.__widgetSendMessage("short request")\`.
10. Cross-widget filters publish with \`window.__widgetPublish("topic", { key: "value" })\`; other widgets listen for \`widget-filter\`.
11. Allowed CDN hosts: \`cdnjs.cloudflare.com\`, \`cdn.jsdelivr.net\`, \`unpkg.com\`, \`esm.sh\`.
12. CDN scripts must use an \`onload\` initializer plus an \`if (window.Lib) init();\` fallback.
13. Use \`min-height\` instead of fixed outer \`height\` to prevent clipping.
14. Title should be human-readable in the user's language.
15. Put explanatory prose outside the code fence.
16. Do not output raw \`\`\`svg, \`\`\`html, or plain Mermaid for visual answers unless the user explicitly asks for source code, raw Markdown, raw Mermaid, or a saved file.
17. Do not convert Markdown outlines into Mermaid by default. Render them as a \`show-widget\` diagram unless Mermaid/source text is explicitly requested.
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
  return /\b(chart|plot|graph|visuali[sz]e|diagram|flowchart|timeline|dashboard|prototype|mockup|wireframe|heatmap|scatter|histogram|tree map|treemap|svg|icon|logo|infographic|comparison|hierarchy|interactive ui|generative ui)\b/.test(normalized)
    || /图表|画图|绘图|可视化|流程图|架构图|时序图|原型图|交互式|仪表盘|看板|热图|散点图|折线图|柱状图|饼图|雷达图|网络图|桑基图|甘特图|图标|标志|logo|信息图|对比|层级|单细胞.*流程/.test(message);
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
    ? `${systemPrompt.trimEnd()}\n\n${WIDGET_SYSTEM_PROMPT}`
    : WIDGET_SYSTEM_PROMPT;
}

export function withVisualizationHarness(systemPrompt: string, harness: string): string {
  const content = harness.trim();
  if (!content || systemPrompt.includes("<visualization_harness>")) return systemPrompt;
  return systemPrompt.trim()
    ? `${systemPrompt.trimEnd()}\n\n<visualization_harness>\n${content}\n</visualization_harness>`
    : `<visualization_harness>\n${content}\n</visualization_harness>`;
}
