export interface TextSegment {
  type: "text";
  content: string;
}

export interface WidgetSegment {
  type: "widget";
  title?: string;
  code: string;
  partial?: boolean;
  showOverlay?: boolean;
}

export type ContentSegment = TextSegment | WidgetSegment;

/**
 * Parse show-widget fences from markdown text. The parser is deliberately
 * tolerant because streamed model output often contains incomplete fences or
 * partial JSON while the widget is still being generated.
 */
export function parseShowWidgets(text: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  // Markers must start on their own line — otherwise inline-code mentions like
  // `show-widget` in prose are mistaken for fences and swallow the real fence
  // opener via the fenceClose lookup.
  const markerRegex = /(^|\n)\s*`{1,3}show-widget`{0,3}\s*(?:\n\s*`{3}(?:json|html)?\s*)?\n?/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let sawMarker = false;

  while ((match = markerRegex.exec(text)) !== null) {
    sawMarker = true;
    const before = text.slice(lastIndex, match.index).trim();
    if (before) segments.push({ type: "text", content: before });

    const afterMarker = match.index + match[0].length;
    const fenceClose = text.indexOf("```", afterMarker);
    const jsonStart = text.indexOf("{", afterMarker);
    const hasNearbyJson =
      jsonStart !== -1 &&
      jsonStart <= afterMarker + 200 &&
      (fenceClose === -1 || jsonStart < fenceClose);

    if (hasNearbyJson) {
      const jsonEnd = findJsonEnd(text, jsonStart);
      if (jsonEnd === -1) {
        const partial = extractTruncatedWidget(text.slice(jsonStart));
        if (partial) segments.push({ type: "widget", ...partial, partial: true });
        lastIndex = text.length;
        break;
      }

      const parsed = parseWidgetContent(text.slice(jsonStart, jsonEnd + 1).trim());
      if (parsed) segments.push({ type: "widget", ...parsed });

      let endPos = jsonEnd + 1;
      const trailingFence = text.slice(endPos, endPos + 16).match(/^\s*\n?`{1,3}\s*/);
      if (trailingFence) endPos += trailingFence[0].length;
      lastIndex = endPos;
      markerRegex.lastIndex = endPos;
      continue;
    }

    if (fenceClose !== -1) {
      const raw = text.slice(afterMarker, fenceClose).trim();
      const parsed = parseWidgetContent(raw);
      if (parsed) {
        segments.push({ type: "widget", ...parsed });
      } else if (raw) {
        segments.push({ type: "text", content: raw });
      }
      lastIndex = fenceClose + 3;
      markerRegex.lastIndex = lastIndex;
    } else {
      const raw = text.slice(afterMarker).trim();
      const parsed = parseWidgetContent(raw);
      if (parsed) {
        const truncated = truncateUnclosedScript(parsed.code);
        segments.push({
          type: "widget",
          title: parsed.title,
          code: truncated.code,
          partial: true,
          showOverlay: truncated.truncated,
        });
      }
      lastIndex = text.length;
      break;
    }
  }

  const after = text.slice(lastIndex).trim();
  if (after) segments.push({ type: "text", content: after });

  if (!sawMarker && segments.length === 0 && text.trim()) {
    segments.push({ type: "text", content: text });
  }

  return segments;
}

function parseWidgetContent(raw: string): { title?: string; code: string } | null {
  if (raw.startsWith("{")) {
    if (!raw.endsWith("}")) return null;
    try {
      const obj = JSON.parse(raw) as { title?: string; widget_code?: string; code?: string };
      const code = obj.widget_code ?? obj.code;
      if (code) {
        return { title: obj.title, code };
      }
    } catch {
      // fall through to lenient repair
    }
    const repaired = repairMalformedJson(raw);
    if (repaired) {
      const code = repaired.widget_code ?? repaired.code;
      if (typeof code === "string" && code.trim()) {
        return {
          title: typeof repaired.title === "string" ? repaired.title : undefined,
          code,
        };
      }
    }
    return null;
  }

  // Accept HTML whose first tag is any common element (not just the whitelist),
  // or that contains a whitelisted tag anywhere.
  if (/^\s*<[a-zA-Z!][^>]*>/.test(raw) || /<(!DOCTYPE|html|svg|canvas|script|style|div)/i.test(raw)) {
    return { code: raw };
  }

  return null;
}

/**
 * Repair common LLM-produced JSON mistakes inside show-widget fences:
 *  - raw control characters (newline/tab/CR) inside string literals
 *    (e.g. `"widget_code":"<style>\n*{...}"` with a literal newline)
 *  - missing commas between object members / array elements
 *    (e.g. `"a":1 "b":2`)
 * Returns the parsed object on success, null if the repair also fails.
 */
function repairMalformedJson(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed;
  } catch {
    // fall through to repair
  }

  let out = "";
  let inString = false;
  let escaped = false;
  let isKeyString = false; // current string literal is an object key
  let expectKey = false; // next string literal will be an object key
  const stack: boolean[] = []; // true = inside object, false = inside array
  let afterValue = false; // just completed a value; next must be ',' or '}' / ']'

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        // Decide whether this quote terminates the string or is a bare quote
        // the model forgot to escape (e.g. HTML text content with quotes).
        const rest = raw.slice(i + 1);
        const ws = /^\s*/.exec(rest)?.[0] ?? "";
        const nextChar = rest[ws.length] ?? "";
        const afterWs = rest.slice(ws.length);
        if (isKeyString) {
          // Key strings end at a quote followed by ':'. Anything else is a
          // bare quote inside the key.
          if (nextChar === ":") {
            out += ch;
            inString = false;
            afterValue = false;
            expectKey = false;
          } else {
            out += "\\\"";
          }
        } else if (nextChar === "" || nextChar === "," || nextChar === "}" || nextChar === "]") {
          // True terminator: followed by ',', '}', ']' or end of input.
          out += ch;
          inString = false;
          afterValue = true;
          expectKey = false;
        } else if (/^"[\s\S]{0,100}?"\s*:/.test(afterWs)) {
          // Missing comma before the next key/value pair.
          out += ch + ",";
          inString = false;
          afterValue = false;
          expectKey = stack[stack.length - 1] === true;
        } else {
          // Bare quote inside the string value: escape it and keep going.
          out += "\\\"";
        }
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        out += "\\n";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) {
        out += "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
        continue;
      }
      out += ch;
      continue;
    }

    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escaped = true;
      continue;
    }

    if (ch === '"') {
      // A string starting right after a completed value means a missing comma.
      if (afterValue) {
        out += ",";
        afterValue = false;
        expectKey = stack[stack.length - 1] === true;
      }
      isKeyString = expectKey;
      expectKey = false;
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (afterValue) out += ",";
      stack.push(ch === "{");
      expectKey = ch === "{";
      afterValue = false;
      out += ch;
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
      afterValue = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      expectKey = stack[stack.length - 1] === true;
      afterValue = false;
      out += ch;
      continue;
    }
    if (ch === ":") {
      afterValue = false; // a value is expected next; no comma needed
      expectKey = false;
      out += ch;
      continue;
    }

    // Scalar values (numbers / true / false / null).
    if (/[0-9tfn-]/.test(ch)) {
      if (afterValue) out += ",";
      out += ch;
      const next = raw[i + 1] ?? "";
      afterValue = /[\s,}\]"'\\]/.test(next);
      continue;
    }
    out += ch;
  }

  try {
    return JSON.parse(out) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function findJsonEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (ch === "\"") {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") depth++;
    if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractTruncatedWidget(fenceBody: string): { title?: string; code: string; showOverlay?: boolean } | null {
  try {
    const parsed = parseWidgetContent(fenceBody);
    if (parsed) return parsed;
  } catch {
    // Expected for partial JSON.
  }

  const keyIdx = fenceBody.indexOf("\"widget_code\"");
  if (keyIdx === -1) return null;
  const colonIdx = fenceBody.indexOf(":", keyIdx + 13);
  if (colonIdx === -1) return null;
  const quoteIdx = fenceBody.indexOf("\"", colonIdx + 1);
  if (quoteIdx === -1) return null;

  let raw = fenceBody.slice(quoteIdx + 1);
  raw = raw.replace(/"\s*\}\s*$/, "");
  if (raw.endsWith("\\")) raw = raw.slice(0, -1);

  const title = fenceBody.match(/"title"\s*:\s*"([^"]*?)"/)?.[1];
  const code = raw
    .replace(/\\\\/g, "\x00BACKSLASH\x00")
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\r/g, "\r")
    .replace(/\\"/g, "\"")
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\x00BACKSLASH\x00/g, "\\");

  const truncated = truncateUnclosedScript(code);
  if (!truncated.code.trim()) return null;
  return { title, code: truncated.code, showOverlay: truncated.truncated };
}

function truncateUnclosedScript(code: string): { code: string; truncated: boolean } {
  const lastScript = code.lastIndexOf("<script");
  if (lastScript === -1) return { code, truncated: false };
  const afterScript = code.slice(lastScript);
  if (/<script[\s\S]*?<\/script>/i.test(afterScript)) {
    return { code, truncated: false };
  }
  return { code: code.slice(0, lastScript).trim(), truncated: true };
}

/**
 * Check if text contains any show-widget fences (including partial ones during streaming).
 */
export function hasWidgetFence(text: string): boolean {
  return /`{1,3}show-widget/.test(text);
}

/**
 * Sanitize widget HTML for streaming preview. Preview mode intentionally
 * removes scripts and event handlers so partial JS is never shown as text.
 */
export function sanitizeForIframe(code: string): string {
  return stripDangerousEmbeds(code);
}

export function sanitizeForStreaming(code: string): string {
  return stripDangerousEmbeds(code)
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']*)/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/\s+(href|src|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']*))/gi, (match, _attr: string, dq?: string, sq?: string, uq?: string) => {
      const url = (dq ?? sq ?? uq ?? "").trim();
      return /^\s*(javascript|data)\s*:/i.test(url) ? "" : match;
    });
}

const DANGEROUS_TAGS = /<(iframe|object|embed|meta|link|base|form)[\s>][\s\S]*?<\/\1>/gi;
const DANGEROUS_VOID = /<(iframe|object|embed|meta|link|base)\b[^>]*\/?>/gi;

function stripDangerousEmbeds(code: string): string {
  return code.replace(DANGEROUS_TAGS, "").replace(DANGEROUS_VOID, "");
}

const THEME_VAR_NAMES = [
  "--bg",
  "--bg-panel",
  "--bg-hover",
  "--bg-selected",
  "--border",
  "--text",
  "--text-muted",
  "--text-dim",
  "--accent",
  "--accent-hover",
];

export function resolveWidgetThemeVars(): Record<string, string> {
  if (typeof document === "undefined") return {};
  const computed = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const name of THEME_VAR_NAMES) {
    const value = computed.getPropertyValue(name).trim();
    if (value) vars[name] = value;
  }
  return vars;
}

export function getWidgetIframeStyleBlock(vars: Record<string, string>): string {
  const mergedVars = {
    "--bg": "#ffffff",
    "--bg-panel": "#f5f5f5",
    "--bg-hover": "#eeeeee",
    "--bg-selected": "#e8e8e8",
    "--border": "#e0e0e0",
    "--text": "#1a1a1a",
    "--text-muted": "#6b7280",
    "--text-dim": "#9ca3af",
    "--accent": "#2563eb",
    "--accent-hover": "#1d4ed8",
    ...vars,
    "--font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  };
  const rootVars = Object.entries(mergedVars)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join("\n");

  return `
:root {
${rootVars}
}
.dark { color-scheme: dark; }
body {
  --color-background-primary: var(--bg, #fff);
  --color-background-secondary: var(--bg-panel, #f5f5f5);
  --color-background-tertiary: var(--bg-hover, #eee);
  --color-text-primary: var(--text, #1a1a1a);
  --color-text-secondary: var(--text-muted, #6b7280);
  --color-text-tertiary: var(--text-dim, #9ca3af);
  --color-border-tertiary: var(--border, #e0e0e0);
  --color-border-secondary: var(--border, #e0e0e0);
  --color-border-primary: var(--accent, #2563eb);
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --border-radius-md: 8px;
  --border-radius-lg: 12px;
  margin: 0;
  padding: 0;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
  color: var(--color-text-primary);
  background: transparent;
}
* { box-sizing: border-box; }
svg { max-width: 100%; height: auto; display: block; }
a { color: var(--accent, #2563eb); }
button, input, select, textarea { font: inherit; }
button {
  border: 1px solid var(--color-border-tertiary);
  border-radius: var(--border-radius-md);
  background: var(--color-background-secondary);
  color: var(--color-text-primary);
  padding: 5px 10px;
  cursor: pointer;
}
button:hover { background: var(--color-background-tertiary); }
input[type="range"] { accent-color: var(--accent, #2563eb); }
`;
}

export function buildReceiverSrcdoc(styleBlock = "", isDark = false): string {
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://esm.sh",
    "style-src 'unsafe-inline'",
    "img-src * data: blob:",
    "font-src * data:",
    "connect-src 'none'",
  ].join("; ");

  return `<!DOCTYPE html>
<html class="${isDark ? "dark" : ""}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
${styleBlock}
</style>
</head>
<body>
<div id="__root" style="height:fit-content;"></div>
<script>
(function() {
  var root = document.getElementById("__root");
  var timer = null;
  var first = true;
  var lastHeight = 0;

  function notifyReady() {
    parent.postMessage({ type: "widget:ready" }, "*");
  }

  function reportHeight() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function() {
      var rect = root.getBoundingClientRect();
      var h = Math.ceil(Math.max(rect.height, document.body.scrollHeight, document.documentElement.scrollHeight));
      if (h > 0 && h !== lastHeight) {
        lastHeight = h;
        parent.postMessage({ type: "widget:resize", height: h, first: first }, "*");
      }
      first = false;
    }, 60);
  }

  function notifyError(message) {
    try {
      parent.postMessage({ type: "widget:error", message: String(message || "Widget render failed.") }, "*");
    } catch (_) {}
  }

  function handleUpdate(html) {
    try {
      root.innerHTML = html;
      reportHeight();
    } catch (error) {
      notifyError(error && error.message ? error.message : error);
    }
  }

  function handleFinalize(html) {
    try {
      var tmp = document.createElement("div");
      tmp.innerHTML = html;
      var nodes = tmp.querySelectorAll("script");
      var scripts = [];
      for (var i = 0; i < nodes.length; i++) {
        var item = { src: nodes[i].src || "", text: nodes[i].textContent || "", attrs: [] };
        for (var j = 0; j < nodes[i].attributes.length; j++) {
          var attr = nodes[i].attributes[j];
          if (attr.name !== "src" && attr.name !== "onload") item.attrs.push({ name: attr.name, value: attr.value });
        }
        scripts.push(item);
        nodes[i].remove();
      }
      var visualHtml = tmp.innerHTML;
      if (root.innerHTML !== visualHtml) root.innerHTML = visualHtml;

      var cdnScripts = scripts.filter(function(s) { return !!s.src; });
      var inlineScripts = scripts.filter(function(s) { return !s.src && s.text; });
      function appendInline() {
        for (var k = 0; k < inlineScripts.length; k++) {
          var s = document.createElement("script");
          s.textContent = inlineScripts[k].text;
          for (var a = 0; a < inlineScripts[k].attrs.length; a++) {
            s.setAttribute(inlineScripts[k].attrs[a].name, inlineScripts[k].attrs[a].value);
          }
          root.appendChild(s);
        }
        reportHeight();
        setTimeout(function() { parent.postMessage({ type: "widget:scriptsReady" }, "*"); }, 50);
      }
      if (cdnScripts.length === 0) {
        appendInline();
      } else {
        var pending = cdnScripts.length;
        function done() { pending--; if (pending <= 0) appendInline(); }
        for (var c = 0; c < cdnScripts.length; c++) {
          var n = document.createElement("script");
          n.src = cdnScripts[c].src;
          n.onload = done;
          n.onerror = done;
          for (var d = 0; d < cdnScripts[c].attrs.length; d++) {
            n.setAttribute(cdnScripts[c].attrs[d].name, cdnScripts[c].attrs[d].value);
          }
          root.appendChild(n);
        }
      }
      reportHeight();
      setTimeout(reportHeight, 150);
      setTimeout(reportHeight, 600);
    } catch (error) {
      notifyError(error && error.message ? error.message : error);
    }
  }

  function handleTheme(vars) {
    Object.entries(vars || {}).forEach(function(_a) {
      var key = _a[0], val = _a[1];
      document.documentElement.style.setProperty(key, val);
    });
    if (typeof arguments[1] === "boolean") {
      document.documentElement.className = arguments[1] ? "dark" : "";
    }
    reportHeight();
  }

  function captureRenderedWidget(requestId) {
    try {
      var html = root.innerHTML;
      var styles = "";
      var styleEls = document.querySelectorAll("style");
      for (var si = 0; si < styleEls.length; si++) {
        styles += styleEls[si].textContent || "";
      }

      var canvases = document.querySelectorAll("canvas");
      var snapshots = [];
      var placeholders = [];
      var hidden = [];
      for (var ci = 0; ci < canvases.length; ci++) {
        try {
          var canvas = canvases[ci];
          var placeholder = document.createElement("img");
          placeholder.setAttribute("data-canvas-export", String(ci));
          placeholder.style.cssText = "width:" + canvas.offsetWidth + "px;height:" + canvas.offsetHeight + "px;display:block;";
          canvas.parentNode.insertBefore(placeholder, canvas);
          placeholders.push(placeholder);
          hidden.push({ node: canvas, display: canvas.style.display });
          canvas.style.display = "none";
          snapshots.push({
            dataUrl: canvas.toDataURL("image/png"),
            width: canvas.offsetWidth,
            height: canvas.offsetHeight,
          });
        } catch (_err) {
          snapshots.push(null);
        }
      }

      html = root.innerHTML;

      for (var pi = 0; pi < placeholders.length; pi++) {
        placeholders[pi].remove();
      }
      for (var hi = 0; hi < hidden.length; hi++) {
        hidden[hi].node.style.display = hidden[hi].display;
      }

      parent.postMessage({
        type: "widget:captured",
        requestId: requestId,
        html: html,
        styles: styles,
        canvases: snapshots,
        bodyWidth: document.body.scrollWidth,
        bodyHeight: document.body.scrollHeight,
      }, "*");
    } catch (_err) {
      parent.postMessage({ type: "widget:captured", requestId: requestId, html: null }, "*");
    }
  }

  var ro = new ResizeObserver(reportHeight);
  ro.observe(root);

  window.addEventListener("message", function(e) {
    if (!e.data || typeof e.data.type !== "string") return;
    switch (e.data.type) {
      case "widget:update": handleUpdate(e.data.html || ""); break;
      case "widget:finalize": handleFinalize(e.data.html || ""); break;
      case "widget:theme": handleTheme(e.data.vars, e.data.isDark); break;
      case "widget:capture": captureRenderedWidget(e.data.requestId); break;
      case "widget:crossFilter":
        window.dispatchEvent(new CustomEvent("widget-filter", { detail: e.data.payload }));
        break;
    }
  });

  document.addEventListener("click", function(e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href");
    if (!href || href.charAt(0) === "#") return;
    e.preventDefault();
    parent.postMessage({ type: "widget:link", href: href }, "*");
  });

  window.__widgetSendMessage = function(text) {
    if (typeof text === "string" && text.length <= 500) {
      parent.postMessage({ type: "widget:sendMessage", text: text }, "*");
    }
  };

  window.__widgetPublish = function(topic, data) {
    if (typeof topic === "string") {
      parent.postMessage({ type: "widget:publish", topic: topic, data: data }, "*");
    }
  };

  notifyReady();
})();
</script>
</body>
</html>`;
}
