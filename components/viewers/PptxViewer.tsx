"use client";

import { useEffect, useState } from "react";
import { FileToolbarButton } from "@/components/FileViewerParts";
import {
  DocumentCanvasBody,
  DocumentCanvasCard,
  DocumentCanvasHeader,
  DocumentCanvasStage,
} from "./DocumentCanvas";
import {
  DocumentOutline,
  DocumentOutlineGrid,
  DocumentOutlineItem,
} from "./DocumentOutline";
import { DocumentSurface } from "./DocumentSurface";

interface Props {
  arrayBuffer: ArrayBuffer;
  fileName?: string;
  toolbarExtra?: React.ReactNode;
}

interface SlideInfo {
  index: number;
  texts: string[];
}

export function PptxViewer({ arrayBuffer, fileName, toolbarExtra }: Props) {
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
    <DocumentSurface
      fileName={fileName}
      pageInfo={slideCount > 0 ? `Slide ${activeSlide + 1} / ${slideCount}` : undefined}
      loading={loading}
      loadingLabel="Loading presentation..."
      error={error}
      bodyStyle={{
        background: "var(--bg-panel)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        padding: 24,
      }}
      extra={
        <>
          {toolbarExtra}
          {slideCount > 1 && (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <FileToolbarButton
                onClick={() => setActiveSlide((s) => Math.max(s - 1, 0))}
                title="Previous slide"
                disabled={activeSlide <= 0}
                style={{ width: 24, height: 24, padding: 0, lineHeight: 1 }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <polyline points="6 2 3 5 6 8" />
                </svg>
              </FileToolbarButton>
              <span style={{ fontSize: 11, color: "var(--text-dim)", minWidth: 28, textAlign: "center" }}>
                {activeSlide + 1}/{slideCount}
              </span>
              <FileToolbarButton
                onClick={() => setActiveSlide((s) => Math.min(s + 1, slideCount - 1))}
                title="Next slide"
                disabled={activeSlide >= slideCount - 1}
                style={{ width: 24, height: 24, padding: 0, lineHeight: 1 }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <polyline points="4 2 7 5 4 8" />
                </svg>
              </FileToolbarButton>
            </div>
          )}
        </>
      }
    >
      {!loading && !error && currentSlide && (
        <DocumentCanvasStage>
          <div
            style={{
              width: "100%",
              maxWidth: 800,
            }}
          >
            <DocumentCanvasCard>
              <DocumentCanvasHeader>
                Slide {currentSlide.index}
              </DocumentCanvasHeader>
              <DocumentCanvasBody style={{ minHeight: 200 }}>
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
              </DocumentCanvasBody>
            </DocumentCanvasCard>

            {slideCount > 1 && (
              <DocumentOutline title="All slides">
                <DocumentOutlineGrid>
                  {slides.map((slide, i) => (
                    <DocumentOutlineItem
                      key={slide.index}
                      title={`Slide ${slide.index}`}
                      summary={slide.texts[0] || "(empty)"}
                      active={i === activeSlide}
                      onClick={() => setActiveSlide(i)}
                    />
                  ))}
                </DocumentOutlineGrid>
              </DocumentOutline>
            )}
          </div>
        </DocumentCanvasStage>
      )}
    </DocumentSurface>
  );
}
