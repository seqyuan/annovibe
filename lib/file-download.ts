"use client";

import { encodeFilePathForApi, getFileName } from "@/lib/file-paths";

function fileDownloadUrl(filePath: string): string {
  return `/api/files/${encodeFilePathForApi(filePath)}?type=read&raw=1`;
}

export async function downloadProjectFile(filePath: string): Promise<void> {
  // Verify the file exists before attempting download
  const check = await fetch(fileDownloadUrl(filePath), { method: "HEAD" });
  if (!check.ok) {
    let msg = `HTTP ${check.status}`;
    try {
      // HEAD may not return a body; if it does, parse JSON error.
      const body = (await check.json().catch(() => null)) as { error?: string } | null;
      if (body?.error) msg = body.error;
    } catch { /* ignore */ }
    throw new Error(msg);
  }

  // Trigger direct browser download — avoids buffering the entire file as a Blob.
  const anchor = document.createElement("a");
  anchor.href = fileDownloadUrl(filePath);
  anchor.download = getFileName(filePath);
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}
