"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "@/hooks/useTheme";

interface Props {
  chart: string;
}

export function isMermaidLanguage(language: string): boolean {
  const normalized = language.trim().toLowerCase();
  return normalized === "mermaid" || normalized === "mmd";
}

export function MermaidDiagram({ chart }: Props) {
  const { isDark } = useTheme();
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const idRef = useRef(`mermaid-${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    let cancelled = false;
    const source = chart.trim();

    setSvg(null);
    setError(null);

    if (!source) {
      setError("Empty Mermaid diagram");
      return;
    }

    import("mermaid")
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: isDark ? "dark" : "default",
          suppressErrorRendering: true,
        });
        return mermaid.parse(source, { suppressErrors: true }).then((parsed) => {
          if (!parsed) throw new Error("Invalid Mermaid syntax");
          return mermaid.render(`${idRef.current}-${Date.now()}`, source);
        });
      })
      .then((result) => {
        if (!cancelled) setSvg(result.svg);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [chart, isDark]);

  if (error) {
    return (
      <div className="mermaid-diagram mermaid-diagram-error">
        <div className="mermaid-diagram-error-title">Mermaid render failed</div>
        <div className="mermaid-diagram-error-message">{error}</div>
        <pre>{chart}</pre>
      </div>
    );
  }

  return (
    <div className="mermaid-diagram">
      {svg ? (
        <div
          className="mermaid-diagram-canvas"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="mermaid-diagram-loading">Rendering diagram...</div>
      )}
    </div>
  );
}
