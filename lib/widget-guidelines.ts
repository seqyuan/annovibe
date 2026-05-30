export type WidgetGuidelineModule = "interactive" | "chart" | "mockup" | "art" | "diagram";

export interface WidgetGuidelineSelection {
  modules: WidgetGuidelineModule[];
  content: string;
}

export const WIDGET_GUIDELINE_MODULES: WidgetGuidelineModule[] = [
  "interactive",
  "chart",
  "mockup",
  "art",
  "diagram",
];

const WIDGET_GUIDELINES_BLOCK_PATTERN = /\n?\s*<widget-guidelines\b[^>]*>[\s\S]*?<\/widget-guidelines>\s*/g;

const CORE_DESIGN_SYSTEM = `## Core widget rules

- Use \`show-widget\` only when a visual, interactive, or UI-shaped answer improves the response.
- Put explanatory prose outside the code fence. The fence contains exactly one JSON object.
- \`widget_code\` is a JSON string: escape quotes and newlines, close the JSON object, then close the fence.
- Do not include DOCTYPE, html, head, body, iframe, object, embed, form, link, base, or meta tags.
- Keep outer backgrounds transparent. Use host variables: \`--bg\`, \`--bg-panel\`, \`--bg-hover\`, \`--border\`, \`--text\`, \`--text-muted\`, \`--text-dim\`, \`--accent\`.
- HTML widgets should stream in this order: \`<style>\`, visible markup, \`<script>\`. SVG widgets should put \`<defs>\` before visible shapes.
- Prefer simple SVG for static visuals and small HTML widgets for controls. Use CDN scripts only when they materially improve the result.
- Allowed CDN hosts: \`cdnjs.cloudflare.com\`, \`cdn.jsdelivr.net\`, \`unpkg.com\`, \`esm.sh\`.
- Use \`min-height\` instead of fixed outer \`height\`; avoid bottom clipping at chat widths.
- Use readable text: no font smaller than 11px, no negative letter spacing, no text overlap.
- Use solid fills and clear borders. Avoid decorative gradients, glow, blur, and busy backgrounds.`;

const COLOR_AND_LAYOUT = `## Color and layout

- Use 2-3 color ramps per widget. Use neutral gray for structure and \`--accent\` or a single saturated ramp for emphasis.
- Good SVG palette: indigo \`#EEF2FF/#C7D2FE/#4F46E5/#3730A3\`, emerald \`#ECFDF5/#A7F3D0/#059669/#065F46\`, amber \`#FFFBEB/#FDE68A/#D97706/#92400E\`, rose \`#FFF1F2/#FECDD3/#E11D48/#9F1239\`, slate \`#F8FAFC/#E2E8F0/#64748B/#334155\`.
- Text on colored fills should use the darkest tone in the same ramp, never pure black on saturated color.
- Cards and nodes: radius 6-10px, border 1px, enough padding for labels.
- If the widget contains several panels, align them to a clear grid rather than nesting cards inside cards.`;

const INTERACTIVE_GUIDELINES = `## Interactive widgets

- Use HTML when the user asks for controls, calculators, filters, dashboards, drill-down, comparison modes, or parameter exploration.
- Controls must visibly change the output. Wire sliders, buttons, toggles, and selects to update values, labels, and charts.
- Keep state in plain JavaScript. Use unique IDs. Initialize after the visible markup exists.
- For clickable follow-up actions, call \`window.__widgetSendMessage("short request")\`.
- For cross-widget filtering, publish with \`window.__widgetPublish("topic", { key: "value" })\` and listen with \`window.addEventListener("widget-filter", function(e) { ... })\`.
- If a CDN library is used, include a fallback initializer: \`if (window.Chart) init();\` after the script tag.
- Keep inline scripts short and resilient. Do not depend on network calls; \`connect-src\` is disabled.`;

const CHART_GUIDELINES = `## Charts and data views

- Choose the chart by data shape: bar for categories, line for trends, scatter for correlation, heatmap for matrices, histogram or box for distributions, Sankey or flow only for flows.
- Always include labels, units when known, legend or direct labels, and a short note outside the fence when interpretation matters.
- SVG is best for simple bar, line, scatter, heatmap, timeline, and matrix charts with modest data. Use \`<svg width="100%" viewBox="0 0 680 H">\`.
- Chart.js is acceptable for interactive line, bar, scatter, doughnut, and mixed charts.
- Chart.js wrapper: \`<div style="position:relative;width:100%;height:320px;min-height:320px"><canvas id="c"></canvas></div>\`; set \`responsive:true\` and \`maintainAspectRatio:false\`.
- Interactive chart controls must update \`chart.data\` or options and then call \`chart.update()\`.
- Use unique canvas IDs if there is more than one chart.
- For script-generated plots, prefer embedding a base64 PNG in an \`<img>\` with \`max-width:100%\`; do not rely on local \`file://\` paths.`;

const MOCKUP_GUIDELINES = `## UI mockups and prototypes

- Use HTML/CSS for app screens, forms, settings panels, tables, dashboards, and product mockups.
- Make the first viewport look like the requested product or workflow, not a landing page unless the user asks for one.
- Use realistic controls: buttons for commands, inputs for text, selects for option sets, checkboxes or toggles for binary settings, tabs for alternate views.
- Keep operational tools dense and scannable. Prefer restrained panels, clear labels, and predictable navigation.
- Include meaningful empty, selected, hover, disabled, and error states when they are relevant to the requested prototype.
- Do not include explanatory help text inside the mockup unless the user asked for onboarding copy.`;

const ART_GUIDELINES = `## SVG illustrations and spatial visuals

- Use SVG for diagrams that are mostly shapes, anatomy, geometry, spatial reasoning, visual metaphors, icons, and explanatory illustrations.
- Start with \`<svg width="100%" viewBox="0 0 680 H" role="img" aria-label="...">\`.
- Keep all content inside x=0..680 and y=0..H. Set H to the lowest element bottom plus at least 32px.
- Use simple paths, circles, rectangles, labels, and callouts. Avoid high-detail art that will not survive compact rendering.
- Label important parts directly. Use leader lines when labels might collide with shapes.
- Prefer inline SVG styles over external CSS for small illustrations.`;

const DIAGRAM_GUIDELINES = `## Diagrams

- Use SVG for flowcharts, architecture diagrams, timelines, dependency maps, sequence-style explanations, hierarchies, cycles, and process views.
- Recommended setup: \`<svg width="100%" viewBox="0 0 680 H"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>...\`.
- Flowchart: left-to-right or top-to-bottom, straight arrows, no more than 4 nodes per row, decision nodes visually distinct.
- Timeline: axis line with event markers, staggered labels, dates aligned and readable.
- Architecture: horizontal layers from user-facing at top to infrastructure at bottom; group related services in bounded regions.
- Hierarchy/tree: root at top, children below, aligned levels, sibling groups balanced.
- Cycle: 3-5 nodes around a loop with curved arrows and a center label.
- Comparison: two parallel groups with matching rows and direct labels.
- Node titles should be short. Minimum node width should fit the longest label plus padding.
- Verify arrows do not cross unrelated boxes and text does not overlap connectors.`;

const MODULE_SECTIONS: Record<WidgetGuidelineModule, string[]> = {
  interactive: [CORE_DESIGN_SYSTEM, COLOR_AND_LAYOUT, INTERACTIVE_GUIDELINES],
  chart: [CORE_DESIGN_SYSTEM, COLOR_AND_LAYOUT, CHART_GUIDELINES],
  mockup: [CORE_DESIGN_SYSTEM, COLOR_AND_LAYOUT, MOCKUP_GUIDELINES, INTERACTIVE_GUIDELINES],
  art: [CORE_DESIGN_SYSTEM, COLOR_AND_LAYOUT, ART_GUIDELINES],
  diagram: [CORE_DESIGN_SYSTEM, COLOR_AND_LAYOUT, ART_GUIDELINES, DIAGRAM_GUIDELINES],
};

const NON_WIDGET_FORMAT_PATTERN = /\b(raw markdown|plain markdown|raw mermaid|plain mermaid|mermaid only|no widgets?|without widgets?|no generative ui|save (it )?(to|as) (a )?file)\b/i;
const NON_WIDGET_FORMAT_ZH_PATTERN = /不要.*widget|不要.*组件|不用.*组件|不要.*生成式\s*UI|只要.*mermaid|原始\s*mermaid|保存到文件/;

const CHART_PATTERN = /\b(chart|plot|graph|visuali[sz]e|data viz|dashboard|trend|time series|timeseries|metric|statistics?|histogram|scatter|heat ?map|box ?plot|volcano|pca|umap|tsne|t-sne|bar chart|line chart|pie chart|donut|treemap|sankey)\b/i;
const CHART_ZH_PATTERN = /图表|画图|绘图|可视化|仪表盘|看板|趋势图|统计图|热图|散点图|折线图|柱状图|条形图|饼图|箱线图|小提琴图|火山图|雷达图|矩阵图|相关性图|降维图/;

const DIAGRAM_PATTERN = /\b(diagram|flowchart|flow chart|architecture|sequence|timeline|workflow|pipeline|process map|dependency|system design|hierarchy|tree|cycle|feedback loop|state machine|mind ?map|concept map)\b/i;
const DIAGRAM_ZH_PATTERN = /流程图|架构图|结构图|时序图|序列图|时间线|工作流|管线|过程图|依赖图|拓扑图|层级图|树状图|循环图|状态机|脑图|概念图|关系图|桑基图/;

const MOCKUP_PATTERN = /\b(mockup|prototype|wireframe|ui prototype|ui mockup|ux mockup|screen design|page layout|app layout|interface prototype|interface mockup|form mockup|settings panel|admin panel mockup|product page|landing page)\b/i;
const MOCKUP_ZH_PATTERN = /原型图|原型|线框图|界面原型|页面原型|布局草图|界面设计|页面设计|设置面板|产品页|落地页|管理台原型|控制台原型/;

const INTERACTIVE_PATTERN = /\b(interactive|control|slider|toggle|filter|drill ?down|calculator|simulator|playground|clickable|button|select|dropdown|tabs?|stepper|what-if|scenario|sortable|editable)\b/i;
const INTERACTIVE_ZH_PATTERN = /交互式|交互|控件|滑块|切换|筛选|过滤|下钻|计算器|模拟器|可点击|按钮|下拉|选项卡|参数|联动|排序|可编辑/;

const ART_PATTERN = /\b(draw|sketch|illustrat(e|ion)|svg|canvas|icon|logo|visual explanation|spatial|geometry|geometric|anatomy|callout)\b/i;
const ART_ZH_PATTERN = /绘制|画一个|插图|示意图|空间|几何|图形|解剖|标注|图解|图示|图标|logo/i;

const WIDGET_PATTERN = /\b(show-widget|generative ui|visual output)\b|\b(create|build|make|generate|render|show)\b.{0,40}\bwidget\b|\bwidget\b.{0,40}\b(showing|for|with)\b/i;
const WIDGET_ZH_PATTERN = /生成式\s*UI|可视化输出/;

function hasMatch(pattern: RegExp, message: string): boolean {
  pattern.lastIndex = 0;
  return pattern.test(message);
}

function hasAnyVisualIntent(message: string): boolean {
  return hasMatch(CHART_PATTERN, message)
    || hasMatch(CHART_ZH_PATTERN, message)
    || hasMatch(DIAGRAM_PATTERN, message)
    || hasMatch(DIAGRAM_ZH_PATTERN, message)
    || hasMatch(MOCKUP_PATTERN, message)
    || hasMatch(MOCKUP_ZH_PATTERN, message)
    || hasMatch(INTERACTIVE_PATTERN, message)
    || hasMatch(INTERACTIVE_ZH_PATTERN, message)
    || hasMatch(ART_PATTERN, message)
    || hasMatch(ART_ZH_PATTERN, message)
    || hasMatch(WIDGET_PATTERN, message)
    || hasMatch(WIDGET_ZH_PATTERN, message);
}

export function selectWidgetGuidelineModules(message: string): WidgetGuidelineModule[] {
  const text = message.trim();
  if (!text || hasMatch(NON_WIDGET_FORMAT_PATTERN, text) || hasMatch(NON_WIDGET_FORMAT_ZH_PATTERN, text)) return [];

  const selected = new Set<WidgetGuidelineModule>();
  const chart = hasMatch(CHART_PATTERN, text) || hasMatch(CHART_ZH_PATTERN, text);
  const diagram = hasMatch(DIAGRAM_PATTERN, text) || hasMatch(DIAGRAM_ZH_PATTERN, text);
  const mockup = hasMatch(MOCKUP_PATTERN, text) || hasMatch(MOCKUP_ZH_PATTERN, text);
  const interactive = hasMatch(INTERACTIVE_PATTERN, text) || hasMatch(INTERACTIVE_ZH_PATTERN, text);
  const art = hasMatch(ART_PATTERN, text) || hasMatch(ART_ZH_PATTERN, text);
  const widget = hasMatch(WIDGET_PATTERN, text) || hasMatch(WIDGET_ZH_PATTERN, text);

  if (interactive) selected.add("interactive");
  if (chart) selected.add("chart");
  if (diagram) selected.add("diagram");
  if (mockup) selected.add("mockup");
  if (art && !chart && !diagram) selected.add("art");

  if (mockup && interactive) selected.add("interactive");
  if (chart && /\b(dashboard|filter|drill ?down|interactive|control|slider|toggle|what-if)\b/i.test(text)) {
    selected.add("interactive");
  }
  if (chart && /仪表盘|看板|筛选|过滤|下钻|交互|滑块|参数|联动/.test(text)) {
    selected.add("interactive");
  }

  if (selected.size === 0 && (widget || hasAnyVisualIntent(text))) {
    selected.add("diagram");
  }

  return WIDGET_GUIDELINE_MODULES.filter((module) => selected.has(module));
}

export function getWidgetGuidelines(modules: WidgetGuidelineModule[]): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const moduleName of modules) {
    for (const section of MODULE_SECTIONS[moduleName]) {
      if (seen.has(section)) continue;
      seen.add(section);
      parts.push(section);
    }
  }
  return parts.join("\n\n");
}

export function getWidgetGuidelinesForMessage(message: string): WidgetGuidelineSelection | null {
  const modules = selectWidgetGuidelineModules(message);
  if (modules.length === 0) return null;
  return { modules, content: getWidgetGuidelines(modules) };
}

export function stripWidgetGuidelines(systemPrompt: string): string {
  return systemPrompt
    .replace(WIDGET_GUIDELINES_BLOCK_PATTERN, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function withWidgetGuidelinesForMessage(systemPrompt: string, message: string): string {
  const base = stripWidgetGuidelines(systemPrompt);
  const selection = getWidgetGuidelinesForMessage(message);
  if (!selection) return base;

  const modules = selection.modules.join(",");
  const block = `<widget-guidelines modules="${modules}">\n${selection.content}\n</widget-guidelines>`;
  return base ? `${base}\n\n${block}` : block;
}
