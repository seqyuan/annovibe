"use client";

import { downloadBlob } from "@/lib/widget-export";
import { encodeFilePathForApi, getFileName } from "@/lib/file-paths";

function fileDownloadUrl(filePath: string): string {
  return `/api/files/${encodeFilePathForApi(filePath)}?type=read&raw=1`;
}

export async function downloadProjectFile(filePath: string): Promise<void> {
  const response = await fetch(fileDownloadUrl(filePath));
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` })) as { error?: string };
    throw new Error(body.error ?? `HTTP ${response.status}`);
  }
  const blob = await response.blob();
  downloadBlob(blob, getFileName(filePath));
}
