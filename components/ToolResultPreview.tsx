"use client";

import { useEffect, useRef, useState } from "react";
import { encodeFilePathForApi, getFileName, normalizeFilePathSlashes } from "@/lib/file-paths";
import type { ImageContent } from "@/lib/types";

const PREVIEW_PATH_RE = /(?:file:\/\/)?(?:(?:[A-Za-z]:[\\/])|\/|~\/|\.{1,2}[\\/]|[A-Za-z0-9_.-]+[\\/])[^`"'<>|\s{}\[\]]+?\.(?:png|jpe?g|webp|gif|svg|bmp|avif|pdf)(?=$|[\s`"'<>|{}\[\]),.;:!?])/gi;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const WINDOWS_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/;
const MAX_LOCAL_PREVIEW_PATHS = 24;

export function imageContentSrc(image: ImageContent): string | null {
  if (image.source?.type === "base64" && image.source.data) {
    return `data:${image.source.media_type ?? "image/png"};base64,${image.source.data}`;
  }
  if (image.source?.type === "url" && image.source.url) return image.source.url;
  if (image.data) return `data:${image.mimeType ?? "image/png"};base64,${image.data}`;
  return null;
}

export function fileReadUrl(filePath: string): string {
  return `/api/files/${encodeFilePathForApi(filePath)}?type=read`;
}

export function normalizeResolvedPath(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const absolute = normalized.startsWith("/") || WINDOWS_ABSOLUTE_RE.test(normalized);
  if (WINDOWS_ABSOLUTE_RE.test(normalized)) return normalized;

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

export function resolveLocalPreviewPath(rawPath: string, cwd?: string): string | null {
  let value = rawPath
    .trim()
    .replace(/^file:\/\//i, "")
    .replace(/[),.;:!?]+$/g, "");

  if (!value || value.startsWith("//")) return null;
  value = normalizeFilePathSlashes(value);

  if (value.startsWith("/") || WINDOWS_ABSOLUTE_RE.test(value)) {
    return normalizeResolvedPath(value);
  }
  if (value.startsWith("~/")) {
    const homeMatch = cwd?.match(/^(\/Users\/[^/]+|\/home\/[^/]+)(?:\/|$)/);
    return homeMatch ? normalizeResolvedPath(`${homeMatch[1]}/${value.slice(2)}`) : null;
  }
  if (!cwd) return null;
  return normalizeResolvedPath(`${cwd.replace(/\/+$/, "")}/${value.replace(/^\.?\//, "")}`);
}

export function extractLocalImagePreviewPaths(text: string | null | undefined, cwd?: string): string[] {
  if (!text) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const markdownImageUrls = new Set<string>();
  for (const match of text.matchAll(/!\[[^\]]*]\(([^)]+)\)/g)) {
    if (match[1]) markdownImageUrls.add(match[1].trim());
  }

  const add = (path: string | null) => {
    if (!path || seen.has(path) || paths.length >= MAX_LOCAL_PREVIEW_PATHS) return;
    seen.add(path);
    paths.push(path);
  };

  PREVIEW_PATH_RE.lastIndex = 0;
  for (const match of text.matchAll(PREVIEW_PATH_RE)) {
    const raw = match[0];
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw) && !/^file:\/\//i.test(raw)) continue;
    const preceding = text.slice(Math.max(0, match.index - 12), match.index);
    if (/[A-Za-z][A-Za-z\d+.-]*:\/?$/.test(preceding) || raw.startsWith("//")) continue;
    if (markdownImageUrls.has(raw)) continue;

    const resolved = resolveLocalPreviewPath(raw, cwd);
    if (!resolved) continue;
    if (IMAGE_EXT_RE.test(resolved)) {
      add(resolved);
    } else if (PDF_EXT_RE.test(resolved)) {
      add(resolved.replace(PDF_EXT_RE, ".png"));
    }
  }
  return paths;
}

export function uniqueImagePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of paths) {
    if (seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
}

export function visibleToolResultText(text: string | null, hasImages: boolean): string | null {
  if (!text || !hasImages) return text;
  return text
    .replace(/\n?\[Current model does not support images\. The image will be omitted from this request\.\]\s*/g, "")
    .trim();
}

export function ImagePreviewGrid({ images, maxHeight = 360 }: { images: ImageContent[]; maxHeight?: number }) {
  if (images.length === 0) return null;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: images.length === 1 ? "minmax(0, 1fr)" : "repeat(auto-fit, minmax(180px, 1fr))",
        gap: 8,
        minWidth: 0,
      }}
    >
      {images.map((image, index) => {
        const src = imageContentSrc(image);
        if (!src) return null;
        return (
          <a
            key={index}
            href={src}
            target="_blank"
            rel="noreferrer"
            title="Open image"
            style={{
              display: "block",
              minWidth: 0,
              border: "1px solid var(--border)",
              borderRadius: 6,
              overflow: "hidden",
              background: "var(--bg)",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt=""
              loading="lazy"
              style={{
                display: "block",
                width: "100%",
                maxHeight,
                objectFit: "contain",
              }}
            />
          </a>
        );
      })}
    </div>
  );
}

export function LocalImagePathPreviewGrid({ imagePaths, maxHeight = 360 }: { imagePaths: string[]; maxHeight?: number }) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const attemptsRef = useRef<Map<string, number>>(new Map());
  const imagePathsKey = imagePaths.join("\0");

  useEffect(() => {
    const active = new Set(imagePaths);
    attemptsRef.current = new Map([...attemptsRef.current].filter(([path]) => active.has(path)));
    setFailed((prev) => {
      const next = new Set([...prev].filter((path) => active.has(path)));
      return next.size === prev.size ? prev : next;
    });
  }, [imagePaths, imagePathsKey]);

  useEffect(() => {
    const retryable = [...failed].some((path) => (attemptsRef.current.get(path) ?? 0) < 3);
    if (!retryable) return;
    const timer = window.setTimeout(() => {
      setFailed((prev) => {
        const next = new Set(prev);
        for (const path of prev) {
          if ((attemptsRef.current.get(path) ?? 0) < 3) next.delete(path);
        }
        return next;
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [failed]);

  const visiblePaths = imagePaths.filter((path) => !failed.has(path));
  if (visiblePaths.length === 0) return null;

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: visiblePaths.length === 1 ? "minmax(0, 1fr)" : "repeat(auto-fit, minmax(180px, 1fr))",
        gap: 8,
        minWidth: 0,
      }}
    >
      {visiblePaths.map((path) => {
        const src = fileReadUrl(path);
        const name = getFileName(path);
        return (
          <a
            key={path}
            href={src}
            target="_blank"
            rel="noreferrer"
            title={path}
            style={{
              display: "block",
              minWidth: 0,
              border: "1px solid var(--border)",
              borderRadius: 6,
              overflow: "hidden",
              background: "var(--bg)",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={name}
              loading="lazy"
              onError={() => {
                attemptsRef.current.set(path, (attemptsRef.current.get(path) ?? 0) + 1);
                setFailed((prev) => {
                  const next = new Set(prev);
                  next.add(path);
                  return next;
                });
              }}
              style={{
                display: "block",
                width: "100%",
                maxHeight,
                objectFit: "contain",
              }}
            />
            <div
              style={{
                padding: "4px 6px",
                borderTop: "1px solid var(--border)",
                color: "var(--text-dim)",
                fontSize: 10,
                fontFamily: "var(--font-mono)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {name}
            </div>
          </a>
        );
      })}
    </div>
  );
}

export function ToolResultPreview({
  text,
  isEmpty,
  isError,
  images,
  imagePaths,
}: {
  text: string;
  isEmpty: boolean;
  isError: boolean;
  images: ImageContent[];
  imagePaths: string[];
}) {
  const hasText = !isEmpty || text.trim().length > 0;
  return (
    <div
      style={{
        borderTop: `1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`,
        background: isError ? "rgba(248,113,113,0.04)" : "var(--bg-subtle)",
      }}
    >
      {images.length > 0 && (
        <div style={{ padding: "10px 10px 0", background: "var(--bg)" }}>
          <ImagePreviewGrid images={images} />
        </div>
      )}
      {imagePaths.length > 0 && (
        <div style={{ padding: "10px 10px 0", background: "var(--bg)" }}>
          <LocalImagePathPreviewGrid imagePaths={imagePaths} />
        </div>
      )}
      {hasText && (
        <pre
          style={{
            margin: 0,
            padding: "8px 10px",
            color: isError ? "#f87171" : (isEmpty ? "var(--text-dim)" : "var(--text-muted)"),
            fontSize: 12,
            lineHeight: 1.5,
            overflow: "auto",
            maxHeight: 400,
            background: "var(--bg)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            fontStyle: isEmpty ? "italic" : "normal",
            opacity: isEmpty ? 0.6 : 1,
          }}
        >
          {isEmpty ? "(no output)" : text}
        </pre>
      )}
    </div>
  );
}
