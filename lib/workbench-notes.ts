import type { WorkbenchArtifactRecord } from "./workbench-artifacts";
import type { WorkbenchCell } from "./workbench-kernel-state";

export interface WorkbenchNote {
  id: string;
  cellIndex: number;
  title: string;
  status: "succeeded" | "failed" | "unknown";
  summary: string;
  artifactIds: string[];
  createdAt?: string;
}

function firstUsefulLine(text: string): string | null {
  const line = text
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item && !item.startsWith("[") && item.length > 2);
  return line ? line.slice(0, 240) : null;
}

export function buildWorkbenchNotes(cells: WorkbenchCell[], artifacts: WorkbenchArtifactRecord[]): WorkbenchNote[] {
  const artifactsByCell = new Map<number, WorkbenchArtifactRecord[]>();
  for (const artifact of artifacts) {
    const cellIndex = artifact.provenance.cellIndex;
    artifactsByCell.set(cellIndex, [...(artifactsByCell.get(cellIndex) ?? []), artifact]);
  }

  return cells.map((cell) => {
    const cellArtifacts = artifactsByCell.get(cell.index) ?? [];
    const artifactNames = cellArtifacts.map((artifact) => artifact.fileName).slice(0, 4);
    const stdoutLine = firstUsefulLine(cell.stdoutPreview);
    const pieces = [
      cell.status === "succeeded" ? "Completed" : cell.status === "failed" ? "Failed" : "Ran",
      cell.title || `Cell #${cell.index}`,
      artifactNames.length > 0 ? `generated ${artifactNames.join(", ")}` : null,
      stdoutLine ? `Output: ${stdoutLine}` : null,
    ].filter(Boolean);

    return {
      id: `cell-${cell.index}`,
      cellIndex: cell.index,
      title: cell.title || `Cell #${cell.index}`,
      status: cell.status,
      summary: pieces.join(". "),
      artifactIds: cellArtifacts.map((artifact) => artifact.id),
      createdAt: cell.createdAt,
    };
  });
}
