import { createHash } from "crypto";
import path from "path";
import type { WorkbenchCell } from "./workbench-kernel-state";

export type WorkbenchArtifactKind = "image" | "table" | "notebook" | "document" | "data" | "other";

export interface WorkbenchArtifactProvenance {
  sessionId: string;
  cellIndex: number;
  toolCallId: string;
  runId?: string;
  language: "python" | "r";
  runtime?: "kernel-lite" | "worker";
  kernelId?: string;
  title: string;
  code: string;
  status: "succeeded" | "failed" | "unknown";
  stdoutPreview: string;
  stderrPreview: string;
  createdAt?: string;
}

export interface WorkbenchArtifactRecord {
  id: string;
  path: string;
  fileName: string;
  kind: WorkbenchArtifactKind;
  mimeType?: string;
  provenance: WorkbenchArtifactProvenance;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);
const TABLE_EXTS = new Set(["csv", "tsv", "xlsx", "xls", "parquet"]);
const NOTEBOOK_EXTS = new Set(["ipynb"]);
const DOCUMENT_EXTS = new Set(["pdf", "html", "htm", "docx", "pptx"]);
const DATA_EXTS = new Set(["rds", "qs", "h5ad", "h5", "loom", "pkl"]);

export function getWorkbenchArtifactKind(filePath: string, mimeType?: string): WorkbenchArtifactKind {
  if (mimeType?.startsWith("image/")) return "image";
  const ext = path.basename(filePath).toLowerCase().split(".").pop() ?? "";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (TABLE_EXTS.has(ext)) return "table";
  if (NOTEBOOK_EXTS.has(ext)) return "notebook";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  if (DATA_EXTS.has(ext)) return "data";
  return "other";
}

export function buildWorkbenchArtifactId(sessionId: string, toolCallId: string, artifactPath: string): string {
  return createHash("sha1").update(`${sessionId}|${toolCallId}|${artifactPath}`).digest("hex").slice(0, 12);
}

export function buildWorkbenchArtifactRecords(sessionId: string, cells: WorkbenchCell[]): WorkbenchArtifactRecord[] {
  const records: WorkbenchArtifactRecord[] = [];
  for (const cell of cells) {
    for (const artifact of cell.artifacts) {
      records.push({
        id: buildWorkbenchArtifactId(sessionId, cell.toolCallId, artifact.path),
        path: artifact.path,
        fileName: path.basename(artifact.path),
        kind: getWorkbenchArtifactKind(artifact.path, artifact.mimeType),
        mimeType: artifact.mimeType,
        provenance: {
          sessionId,
          cellIndex: cell.index,
          toolCallId: cell.toolCallId,
          runId: cell.runId,
          language: cell.language,
          runtime: cell.runtime,
          kernelId: cell.kernelId,
          title: cell.title,
          code: cell.code,
          status: cell.status,
          stdoutPreview: cell.stdoutPreview,
          stderrPreview: cell.stderrPreview,
          createdAt: cell.createdAt,
        },
      });
    }
  }
  return records;
}
