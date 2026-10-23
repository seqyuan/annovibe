"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePreviewWithSave } from "./ImagePreviewWithSave";
import { TerminalOutput } from "@/components/TerminalOutput";
import { encodeFilePathForApi, getFileName, resolveLocalPath } from "@/lib/file-paths";
import type { ImageContent } from "@/lib/types";
import { useSessionMediaSessionId } from "@/components/SessionMediaContext";

const PREVIEW_PATH_RE = /(?:file:\/\/)?(?:(?:[A-Za-z]:[\\/])|\/|~\/|\.{1,2}[\\/]|[A-Za-z0-9_.-]+[\\/])[^`"'<>|\s{}\[\]]+?\.(?:png|jpe?g|webp|gif|svg|bmp|avif|pdf)(?=$|[\s`"'<>|{}\[\]),.;:!?])/gi;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const MAX_LOCAL_PREVIEW_PATHS = 24;

export function imageContentSrc(image: ImageContent): string | null {
  if (image.path) return fileReadUrl(image.path);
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

export function resolveLocalPreviewPath(rawPath: string, cwd?: string): string | null {
  return resolveLocalPath(rawPath, cwd);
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

function DeferredImageTile({ image, maxHeight }: { image: ImageContent; maxHeight: number }) {
  const sessionId = useSessionMediaSessionId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const requestedRef = useRef(false);
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (requestedRef.current && (src || loading)) return;
    requestedRef.current = true;
    if (!sessionId || image.blockIndex === undefined) {
      setError("Image unavailable");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        kind: "image",
        blockIndex: String(image.blockIndex),
      });
      if (image.toolCallId) params.set("toolCallId", image.toolCallId);
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/media?${params.toString()}`,
        { cache: "no-store" },
      );
      const data = await res.json() as {
        data?: string;
        mimeType?: string;
        path?: string;
        url?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.data) {
        setSrc(`data:${data.mimeType ?? image.mimeType ?? "image/png"};base64,${data.data}`);
      } else if (data.path) {
        setSrc(fileReadUrl(data.path));
      } else if (data.url) {
        setSrc(data.url);
      } else {
        throw new Error("Image payload not found");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [image.blockIndex, image.mimeType, image.toolCallId, loading, sessionId, src]);

  useEffect(() => {
    // Auto-load at most once. A failed load stays a clickable retry button.
    if (src || requestedRef.current || !buttonRef.current) return;
    if (typeof IntersectionObserver === "undefined") {
      void load();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    }, { rootMargin: "300px" });
    observer.observe(buttonRef.current);
    return () => observer.disconnect();
  }, [load, src]);

  if (src) {
    return (
      <a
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
          style={{ display: "block", width: "100%", maxHeight, objectFit: "contain" }}
        />
      </a>
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => { requestedRef.current = false; void load(); }}
      title={error ?? "Load image"}
      style={{
        minHeight: 88,
        padding: "12px 10px",
        border: "1px dashed var(--border)",
        borderRadius: 6,
        background: "var(--bg)",
        color: error ? "#f87171" : "var(--text-dim)",
        fontSize: 11.5,
        cursor: "pointer",
      }}
    >
      {loading ? "Loading image…" : error ? "Image unavailable — click to retry" : "Load image"}
    </button>
  );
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
        if (image.deferred && !imageContentSrc(image)) {
          return <DeferredImageTile key={image.blockIndex ?? index} image={image} maxHeight={maxHeight} />;
        }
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
  toolDetails,
}: {
  text: string;
  isEmpty: boolean;
  isError: boolean;
  images: ImageContent[];
  imagePaths: string[];
  toolDetails?: unknown;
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
          {(toolDetails as { schema?: string; replayToken?: string; saveTargetKind?: string } | null)
            ?.schema === "kernel-plot.render.v1" ? (
            <ImagePreviewWithSave
              imageData={images[0].data ?? (images[0].source as { data?: string })?.data ?? ""}
              mimeType={images[0].mimeType ?? (images[0].source as { media_type?: string })?.media_type ?? "image/png"}
              width={null}
              height={null}
              replayToken={(toolDetails as { replayToken?: string }).replayToken ?? null}
              saveTargetKind={(toolDetails as { saveTargetKind?: "object" | "device" }).saveTargetKind ?? null}
            />
          ) : (
            <ImagePreviewGrid images={images} />
          )}
        </div>
      )}
      {imagePaths.length > 0 && (
        <div style={{ padding: "10px 10px 0", background: "var(--bg)" }}>
          <LocalImagePathPreviewGrid imagePaths={imagePaths} />
        </div>
      )}
      {hasText && (
        <TerminalOutput
          text={isEmpty ? "(no output)" : text}
          maxHeight={400}
          collapsible
          textColor={isError ? "#f87171" : (isEmpty ? "var(--text-dim)" : "var(--text-muted)")}
          background="var(--bg)"
          empty={isEmpty}
        />
      )}
    </div>
  );
}
