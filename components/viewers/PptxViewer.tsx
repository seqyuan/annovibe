"use client";

import { useEffect, useState } from "react";
import { DocumentToolbar } from "./DocumentToolbar";

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
}

interface SlideInfo {
  index: number;
  texts: string[];
}

export function PptxViewer({ arrayBuffer, fileName }: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [slides, setSlides] = useState<SlideInfo[]>([]);
  const [activeSlide, setActiveSlide] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function parse() {
      setLoading(true);
      setError(null);

      try {
        const JSZip = (await import("jszip")).default;
        const zip = await JSZip.loadAsync(arrayBuffer);

        // Find slide files: ppt/slides/slideN.xml
        const slideFiles: { name: string; index: number }[] = [];
        zip.forEach((relativePath) => {
          const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(relativePath);
          if (match) {
            slideFiles.push({ name: relativePath, index: parseInt(match[1], 10) });
          }
        });
        slideFiles.sort((a, b) => a.index - b.index);

        const parsedSlides: SlideInfo[] = [];

        for (const sf of slideFiles) {
          if (cancelled) return;
          const xmlStr = await zip.file(sf.name)!.async("string");

          // Extract text from <a:t> elements
          const textRegex = /<a:t[^>]*>([^<]*)<\/a:t>/g;
          const texts: string[] = [];
          let match: RegExpExecArray | null;
          while ((match = textRegex.exec(xmlStr)) !== null) {
            const t = match[1].trim();
            if (t) texts.push(t);
          }

          // Extract image references for potential future use
          // const imgRegex = /<a:blip[^>]*r:embed="([^"]+)"/g;

          parsedSlides.push({ index: sf.index, texts });
        }

        if (!cancelled) {
          setSlides(parsedSlides);
          setLoading(false);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          console.error("PPTX parse error:", err);
          setError(String(err));
          setLoading(false);
        }
      }
    }

    parse();
    return () => { cancelled = true; };
  }, [arrayBuffer]);

  const currentSlide = slides[activeSlide];
  const slideCount = slides.length;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <DocumentToolbar
        fileName={fileName}
        pageInfo={slideCount > 0 ? `Slide ${activeSlide + 1} / ${slideCount}` : undefined}
        extra={
          slideCount > 1 && (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                onClick={() => setActiveSlide((s) => Math.max(s - 1, 0))}
                disabled={activeSlide <= 0}
                style={{ ...toolbarBtnStyle, opacity: activeSlide <= 0 ? 0.4 : 1 }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <polyline points="6 2 3 5 6 8" />
                </svg>
              </button>
              <span style={{ fontSize: 11, color: "var(--text-dim)", minWidth: 28, textAlign: "center" }}>
                {activeSlide + 1}/{slideCount}
              </span>
              <button
                onClick={() => setActiveSlide((s) => Math.min(s + 1, slideCount - 1))}
                disabled={activeSlide >= slideCount - 1}
                style={{ ...toolbarBtnStyle, opacity: activeSlide >= slideCount - 1 ? 0.4 : 1 }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <polyline points="4 2 7 5 4 8" />
                </svg>
              </button>
            </div>
          )
        }
      />
      <div style={{ flex: 1, overflow: "auto", background: "var(--bg-panel)", display: "flex", justifyContent: "center", alignItems: "flex-start", padding: 24 }}>
        {loading && (
          <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "40px 16px", textAlign: "center" }}>
            Loading presentation...
          </div>
        )}
        {error && (
          <div style={{ color: "#f87171", fontSize: 13, padding: "40px 16px", textAlign: "center" }}>{error}</div>
        )}
        {!loading && !error && currentSlide && (
          <div
            style={{
              width: "100%",
              maxWidth: 800,
            }}
          >
            {/* Slide preview card */}
            <div
              style={{
                background: "#fff",
                border: "1px solid var(--border)",
                borderRadius: 8,
                boxShadow: "0 2px 8px rgba(0,0,0,0.08)",
                overflow: "hidden",
              }}
            >
              {/* Slide header mimicking title bar */}
              <div
                style={{
                  padding: "8px 16px",
                  background: "var(--bg)",
                  borderBottom: "1px solid var(--border)",
                  fontSize: 11,
                  color: "var(--text-dim)",
                  fontFamily: "var(--font-mono)",
                }}
              >
                Slide {currentSlide.index}
              </div>
              {/* Slide content */}
              <div style={{ padding: "24px 32px 40px", minHeight: 200 }}>
                {currentSlide.texts.length === 0 ? (
                  <div style={{ color: "var(--text-dim)", fontStyle: "italic", fontSize: 13 }}>(No text content)</div>
                ) : (
                  <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
                    {currentSlide.texts.map((text, i) => (
                      <li
                        key={i}
                        style={{
                          padding: "4px 0",
                          fontSize: 14,
                          lineHeight: 1.6,
                          color: "var(--text)",
                          borderBottom: i < currentSlide.texts.length - 1 ? "1px solid var(--bg-panel)" : "none",
                        }}
                      >
                        {text}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* All slides list */}
            {slideCount > 1 && (
              <div style={{ marginTop: 24 }}>
                <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8 }}>All slides</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 8 }}>
                  {slides.map((slide, i) => (
                    <button
                      key={slide.index}
                      onClick={() => setActiveSlide(i)}
                      style={{
                        padding: "10px 12px",
                        background: i === activeSlide ? "var(--bg-selected)" : "var(--bg)",
                        border: i === activeSlide ? "2px solid var(--accent)" : "1px solid var(--border)",
                        borderRadius: 6,
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 11,
                        color: "var(--text-muted)",
                        transition: "border-color 0.12s, background 0.12s",
                      }}
                      onMouseEnter={(e) => {
                        if (i !== activeSlide) e.currentTarget.style.background = "var(--bg-hover)";
                      }}
                      onMouseLeave={(e) => {
                        if (i !== activeSlide) e.currentTarget.style.background = "var(--bg)";
                      }}
                    >
                      <div style={{ fontWeight: 600, marginBottom: 2, color: "var(--text)" }}>Slide {slide.index}</div>
                      <div style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}>
                        {slide.texts[0] || "(empty)"}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const toolbarBtnStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 24,
  height: 24,
  padding: 0,
  background: "none",
  border: "1px solid var(--border)",
  borderRadius: 4,
  color: "var(--text-muted)",
  cursor: "pointer",
};
