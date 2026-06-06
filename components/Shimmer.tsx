"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { useEffect, useState } from "react";

const SMOKE_REDUCED_MOTION_EVENT = "smoke-reduced-motion-change";

function getSmokeReducedMotionOverride(): boolean | null {
  if (typeof document === "undefined") return null;
  const value = document.documentElement.dataset.smokeReducedMotion;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

interface TextShimmerProps extends HTMLAttributes<HTMLSpanElement> {
  /** Animation cycle duration in seconds (default 2). */
  duration?: number;
}

/**
 * Animated gradient shimmer for inline text, e.g. "Thinking…" or "Running…".
 * Respects prefers-reduced-motion — renders static text when true.
 */
export function TextShimmer({ children, duration = 2, style, ...props }: TextShimmerProps) {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncReducedMotion = () => {
      const override = getSmokeReducedMotionOverride();
      setReducedMotion(override ?? mq.matches);
    };
    syncReducedMotion();
    const mediaHandler = (e: MediaQueryListEvent) => {
      if (getSmokeReducedMotionOverride() === null) setReducedMotion(e.matches);
    };
    const smokeHandler = () => syncReducedMotion();
    mq.addEventListener("change", mediaHandler);
    window.addEventListener(SMOKE_REDUCED_MOTION_EVENT, smokeHandler);
    return () => {
      mq.removeEventListener("change", mediaHandler);
      window.removeEventListener(SMOKE_REDUCED_MOTION_EVENT, smokeHandler);
    };
  }, []);

  if (reducedMotion) {
    return <span {...props}>{children}</span>;
  }

  return (
    <span
      style={{
        display: "inline-block",
        backgroundImage:
          "linear-gradient(90deg, var(--text-dim) 25%, var(--text-muted) 50%, var(--text-dim) 75%)",
        backgroundSize: "200% 100%",
        backgroundClip: "text",
        WebkitBackgroundClip: "text",
        WebkitTextFillColor: "transparent",
        color: "transparent",
        animation: `text-shimmer ${duration}s linear infinite`,
        ...style,
      }}
      {...props}
    >
      {children}
    </span>
  );
}

interface SurfaceShimmerProps {
  /** Optional className for the outer container. */
  className?: string;
  style?: CSSProperties;
  height?: number | string;
}

/**
 * Skeleton / loading shimmer for block-level placeholders,
 * e.g. Widget loading, a placeholder while a code block resolves.
 * Respects prefers-reduced-motion — renders a flat muted background when true.
 */
export function SurfaceShimmer({ className, style, height = 80 }: SurfaceShimmerProps) {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncReducedMotion = () => {
      const override = getSmokeReducedMotionOverride();
      setReducedMotion(override ?? mq.matches);
    };
    syncReducedMotion();
    const mediaHandler = (e: MediaQueryListEvent) => {
      if (getSmokeReducedMotionOverride() === null) setReducedMotion(e.matches);
    };
    const smokeHandler = () => syncReducedMotion();
    mq.addEventListener("change", mediaHandler);
    window.addEventListener(SMOKE_REDUCED_MOTION_EVENT, smokeHandler);
    return () => {
      mq.removeEventListener("change", mediaHandler);
      window.removeEventListener(SMOKE_REDUCED_MOTION_EVENT, smokeHandler);
    };
  }, []);

  const baseStyle: CSSProperties = {
    borderRadius: 6,
    background: "var(--bg-panel)",
    overflow: "hidden",
    height,
    ...style,
  };

  if (reducedMotion) {
    return <div className={className} style={baseStyle} />;
  }

  return (
    <div className={className} style={baseStyle}>
      <div
        style={{
          width: "100%",
          height: "100%",
          background:
            "linear-gradient(90deg, transparent 0%, var(--bg-hover) 50%, transparent 100%)",
          backgroundSize: "200% 100%",
          animation: "surface-shimmer 1.5s ease-in-out infinite",
        }}
      />
    </div>
  );
}
