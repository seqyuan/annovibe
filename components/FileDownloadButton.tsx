"use client";

import { useState } from "react";
import { downloadProjectFile } from "@/lib/file-download";

interface Props {
  filePath: string;
}

export function FileDownloadButton({ filePath }: Props) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  return (
    <button
      onClick={() => {
        setDownloadError(null);
        setDownloading(true);
        void downloadProjectFile(filePath)
          .catch((err) => setDownloadError(err instanceof Error ? err.message : String(err)))
          .finally(() => setDownloading(false));
      }}
      disabled={downloading}
      title={downloadError ?? "Download original file"}
      style={{
        padding: "2px 10px",
        fontSize: 11,
        cursor: "pointer",
        background: "var(--bg-hover)",
        color: "var(--text-muted)",
        border: "1px solid var(--border)",
        borderRadius: 5,
        fontWeight: 600,
        opacity: downloading ? 0.7 : 1,
        ...(downloadError ? { borderColor: "#ef4444", color: "#ef4444" } : {}),
      }}
      onMouseEnter={(e) => {
        if (downloading) return;
        e.currentTarget.style.background = "var(--accent)";
        e.currentTarget.style.color = "#fff";
        e.currentTarget.style.borderColor = "var(--accent)";
      }}
      onMouseLeave={(e) => {
        if (downloadError) return;
        e.currentTarget.style.background = "var(--bg-hover)";
        e.currentTarget.style.color = "var(--text-muted)";
        e.currentTarget.style.borderColor = "var(--border)";
      }}
    >
      {downloading ? "Downloading…" : "Download"}
    </button>
  );
}
