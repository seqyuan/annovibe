"use client";

import { sanitizeForIframe } from "@/lib/widget-utils";

export interface WidgetCanvasSnapshot {
  dataUrl: string;
  width: number;
  height: number;
}

export interface WidgetCapturePayload {
  html: string | null;
  styles?: string;
  canvases?: Array<WidgetCanvasSnapshot | null>;
  bodyWidth?: number;
  bodyHeight?: number;
}

const DEFAULT_EXPORT_WIDTH = 640;
const DEFAULT_EXPORT_HEIGHT = 360;
const MIN_EXPORT_WIDTH = 240;
const MIN_EXPORT_HEIGHT = 80;
const MAX_EXPORT_WIDTH = 2000;
const MAX_EXPORT_HEIGHT = 4000;
const MAX_EXPORT_PIXELS = 8_000_000;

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

export function buildShowWidgetSource(code: string, title?: string): string {
  const data: { title?: string; widget_code: string } = { widget_code: code };
  if (title?.trim()) data.title = title.trim();
  return "```show-widget\n" + JSON.stringify(data, null, 2) + "\n```";
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.inset = "0";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!ok) throw new Error("Clipboard copy failed.");
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function safeWidgetFilename(title?: string): string {
  const name = (title || "widget").trim() || "widget";
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "widget";
}

export async function exportWidgetPng(options: {
  code: string;
  capture?: WidgetCapturePayload;
}): Promise<Blob> {
  const svgBlob = await tryExportSvgCodeAsPng(options.code);
  if (svgBlob) return svgBlob;
  if (options.capture) return exportCapturedWidgetAsPng(options.capture);
  throw new Error("PNG export needs a rendered widget capture.");
}

async function tryExportSvgCodeAsPng(code: string): Promise<Blob | null> {
  const svg = extractSvgElement(code);
  if (!svg) return null;

  sanitizeElementForExport(svg);
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");

  const size = normalizeExportSize(getSvgSize(svg));
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  if (!svg.getAttribute("viewBox")) {
    svg.setAttribute("viewBox", "0 0 " + size.width + " " + size.height);
  }

  const markup = resolveCssVarsInString(new XMLSerializer().serializeToString(svg));
  return svgMarkupToPngBlob(markup, size.width, size.height);
}

function exportCapturedWidgetAsPng(capture: WidgetCapturePayload): Promise<Blob> {
  if (!capture.html) {
    throw new Error("The widget did not provide capturable HTML.");
  }

  const size = normalizeExportSize({
    width: capture.bodyWidth || DEFAULT_EXPORT_WIDTH,
    height: capture.bodyHeight || DEFAULT_EXPORT_HEIGHT,
  });
  const html = serializeCapturedHtml(capture);
  if (!html.trim()) {
    throw new Error("The widget capture was empty.");
  }

  const styles = buildCapturedStyles(capture.styles);
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + size.width + '" height="' + size.height + '" viewBox="0 0 ' + size.width + " " + size.height + '">',
    "<defs><style><![CDATA[" + styles.replace(/\]\]>/g, "]]]]><![CDATA[>") + "]]></style></defs>",
    '<foreignObject x="0" y="0" width="100%" height="100%">',
    '<div xmlns="http://www.w3.org/1999/xhtml" id="__widget_export_root" style="width:' + size.width + "px;min-height:" + size.height + 'px;overflow:visible;">',
    html,
    "</div>",
    "</foreignObject>",
    "</svg>",
  ].join("");

  return svgMarkupToPngBlob(resolveCssVarsInString(svg), size.width, size.height);
}

function extractSvgElement(code: string): SVGSVGElement | null {
  const sanitized = sanitizeForIframe(code).trim();
  if (!/^<\s*(style|svg)\b/i.test(sanitized)) return null;

  const doc = new DOMParser().parseFromString(sanitized, "text/html");
  const elements = Array.from(doc.body.children);
  const svgElements = elements.filter((element) => element.tagName.toLowerCase() === "svg");
  const nonStyleElements = elements.filter((element) => element.tagName.toLowerCase() !== "style");
  if (svgElements.length !== 1 || nonStyleElements.length !== 1) return null;

  const svg = svgElements[0].cloneNode(true) as SVGSVGElement;
  const styles = Array.from(doc.body.querySelectorAll("style"))
    .map((style) => style.textContent || "")
    .join("\n")
    .trim();
  if (styles) {
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = styles;
    svg.insertBefore(style, svg.firstChild);
  }
  return svg;
}

function serializeCapturedHtml(capture: WidgetCapturePayload): string {
  const template = document.createElement("template");
  template.innerHTML = sanitizeForIframe(capture.html || "");

  const root = document.createElement("div");
  root.appendChild(template.content.cloneNode(true));

  for (const img of Array.from(root.querySelectorAll("img[data-canvas-export]"))) {
    const index = Number(img.getAttribute("data-canvas-export"));
    const snapshot = Number.isFinite(index) ? capture.canvases?.[index] : null;
    if (!snapshot?.dataUrl) {
      img.remove();
      continue;
    }
    img.setAttribute("src", snapshot.dataUrl);
    img.setAttribute("width", String(snapshot.width));
    img.setAttribute("height", String(snapshot.height));
    img.setAttribute("style", mergeInlineStyle(img.getAttribute("style"), {
      width: snapshot.width + "px",
      height: snapshot.height + "px",
      display: "block",
    }));
  }

  sanitizeElementForExport(root);
  return Array.from(root.childNodes)
    .map((node) => new XMLSerializer().serializeToString(node))
    .join("");
}

function sanitizeElementForExport(root: Element): void {
  for (const el of Array.from(root.querySelectorAll("script, iframe, object, embed, meta, link, base, form"))) {
    el.remove();
  }

  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if ((name === "href" || name === "src" || name.endsWith(":href")) && /^\s*(javascript|data:text\/html)/i.test(value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

function getSvgSize(svg: SVGSVGElement): { width: number; height: number } {
  const viewBox = parseViewBox(svg.getAttribute("viewBox"));
  const width = parseSvgLength(svg.getAttribute("width")) ?? viewBox?.width ?? DEFAULT_EXPORT_WIDTH;
  const ratio = viewBox ? viewBox.height / viewBox.width : DEFAULT_EXPORT_HEIGHT / DEFAULT_EXPORT_WIDTH;
  const height = parseSvgLength(svg.getAttribute("height")) ?? viewBox?.height ?? width * ratio;
  return { width, height };
}

function parseViewBox(value: string | null): { width: number; height: number } | null {
  if (!value) return null;
  const parts = value.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return null;
  if (parts[2] <= 0 || parts[3] <= 0) return null;
  return { width: parts[2], height: parts[3] };
}

function parseSvgLength(value: string | null): number | null {
  if (!value || value.includes("%")) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function normalizeExportSize(size: { width: number; height: number }): { width: number; height: number } {
  let width = clamp(Math.ceil(size.width || DEFAULT_EXPORT_WIDTH), MIN_EXPORT_WIDTH, MAX_EXPORT_WIDTH);
  let height = clamp(Math.ceil(size.height || DEFAULT_EXPORT_HEIGHT), MIN_EXPORT_HEIGHT, MAX_EXPORT_HEIGHT);
  const pixels = width * height;
  if (pixels > MAX_EXPORT_PIXELS) {
    const scale = Math.sqrt(MAX_EXPORT_PIXELS / pixels);
    width = Math.max(MIN_EXPORT_WIDTH, Math.floor(width * scale));
    height = Math.max(MIN_EXPORT_HEIGHT, Math.floor(height * scale));
  }
  return { width, height };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function svgMarkupToPngBlob(svg: string, width: number, height: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.ceil(width * scale);
        canvas.height = Math.ceil(height * scale);
        canvas.style.width = width + "px";
        canvas.style.height = height + "px";
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas is not available.");
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Canvas export returned no image."));
        }, "image/png");
      } catch (error) {
        reject(error instanceof Error ? error : new Error("PNG export failed."));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("The browser could not render this widget as PNG."));
    };
    img.src = url;
  });
}

function buildCapturedStyles(capturedStyles?: string): string {
  return [
    capturedStyles || "",
    "#__widget_export_root{" + buildCssVarDeclarations() + "font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",system-ui,sans-serif;font-size:14px;line-height:1.6;color:var(--text,#1a1a1a);background:transparent;}",
    "#__widget_export_root *{box-sizing:border-box;}",
    "#__widget_export_root svg{max-width:100%;height:auto;display:block;}",
  ].join("\n");
}

function buildCssVarDeclarations(): string {
  if (typeof document === "undefined") return "";
  const computed = getComputedStyle(document.documentElement);
  return THEME_VAR_NAMES
    .map((name) => {
      const value = computed.getPropertyValue(name).trim();
      return value ? name + ":" + value + ";" : "";
    })
    .join("");
}

function resolveCssVarsInString(input: string): string {
  if (typeof document === "undefined") return input;
  const computed = getComputedStyle(document.documentElement);
  return input.replace(/var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\)/g, (_match, name: string, fallback?: string) => {
    return computed.getPropertyValue(name).trim() || fallback?.trim() || "#000";
  });
}

function mergeInlineStyle(current: string | null, next: Record<string, string>): string {
  const parts = new Map<string, string>();
  for (const item of (current || "").split(";")) {
    const [key, ...value] = item.split(":");
    if (key?.trim() && value.length > 0) parts.set(key.trim(), value.join(":").trim());
  }
  for (const [key, value] of Object.entries(next)) parts.set(key, value);
  return Array.from(parts.entries()).map(([key, value]) => key + ":" + value).join(";");
}
