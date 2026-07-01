import { existsSync } from "fs";
import type { WorkbenchArtifactRecord } from "./workbench-artifacts";
import type { WorkbenchKernelState } from "./workbench-kernel-state";

export type WorkbenchReviewSeverity = "info" | "warning" | "error";

export type WorkbenchReviewIssueCode =
  | "artifact_missing_file"
  | "artifact_missing_provenance"
  | "artifact_failed_cell"
  | "artifact_unknown_cell_status"
  | "assistant_untraced_number";

export interface WorkbenchReviewIssue {
  id: string;
  severity: WorkbenchReviewSeverity;
  code: WorkbenchReviewIssueCode;
  title: string;
  detail: string;
  artifactId?: string;
  cellIndex?: number;
  messageId?: string;
}

export interface WorkbenchReview {
  generatedAt: string;
  issueCounts: Record<WorkbenchReviewSeverity, number>;
  issues: WorkbenchReviewIssue[];
}

function countIssues(issues: WorkbenchReviewIssue[]): Record<WorkbenchReviewSeverity, number> {
  return {
    info: issues.filter((issue) => issue.severity === "info").length,
    warning: issues.filter((issue) => issue.severity === "warning").length,
    error: issues.filter((issue) => issue.severity === "error").length,
  };
}

function extractLikelyResultNumbers(text: string): string[] {
  const withoutCode = text.replace(/```[\s\S]*?```/g, " ");
  const matches = withoutCode.match(/(?:p\s*[<=>]\s*)?\b\d+(?:\.\d+)?(?:e[-+]?\d+)?\s*%?/gi) ?? [];
  return [...new Set(matches.map((item) => item.trim()).filter((item) => {
    const plain = item.replace(/[^0-9.]/g, "");
    if (!plain) return false;
    const numeric = Number(plain);
    if (!Number.isFinite(numeric)) return false;
    if (numeric >= 1900 && numeric <= 2100) return false;
    return item.includes(".") || item.includes("%") || /^p\s*[<=>]/i.test(item) || numeric >= 10;
  }))];
}

function buildEvidenceText(state: WorkbenchKernelState, artifacts: WorkbenchArtifactRecord[]): string {
  const cellText = state.cells.map((cell) => [cell.stdoutPreview, cell.stderrPreview].join("\n")).join("\n");
  const artifactNames = artifacts.map((artifact) => artifact.fileName).join("\n");
  return `${cellText}\n${artifactNames}`;
}

export function reviewWorkbenchArtifacts(artifacts: WorkbenchArtifactRecord[]): WorkbenchReviewIssue[] {
  const issues: WorkbenchReviewIssue[] = [];
  for (const artifact of artifacts) {
    if (!artifact.provenance) {
      issues.push({
        id: `${artifact.id}-missing-provenance`,
        severity: "error",
        code: "artifact_missing_provenance",
        title: "Artifact provenance is missing",
        detail: `${artifact.fileName} is missing the cell and tool-call context that produced it.`,
        artifactId: artifact.id,
      });
      continue;
    }

    if (!existsSync(artifact.path)) {
      issues.push({
        id: `${artifact.id}-missing-file`,
        severity: "error",
        code: "artifact_missing_file",
        title: "Artifact file is missing",
        detail: `${artifact.fileName} was recorded in the session but does not exist on disk.`,
        artifactId: artifact.id,
        cellIndex: artifact.provenance.cellIndex,
      });
    }
    if (artifact.provenance.status === "failed") {
      issues.push({
        id: `${artifact.id}-failed-cell`,
        severity: "warning",
        code: "artifact_failed_cell",
        title: "Artifact came from a failed cell",
        detail: `${artifact.fileName} is linked to cell #${artifact.provenance.cellIndex}, which failed. Check whether the file is stale or partial.`,
        artifactId: artifact.id,
        cellIndex: artifact.provenance.cellIndex,
      });
    }
    if (artifact.provenance.status === "unknown") {
      issues.push({
        id: `${artifact.id}-unknown-status`,
        severity: "info",
        code: "artifact_unknown_cell_status",
        title: "Artifact run status is unknown",
        detail: `${artifact.fileName} is linked to cell #${artifact.provenance.cellIndex}, but the parser could not confirm success.`,
        artifactId: artifact.id,
        cellIndex: artifact.provenance.cellIndex,
      });
    }
  }
  return issues;
}

export function reviewAssistantNumbers(input: {
  assistantText: string;
  evidenceText: string;
  messageId?: string;
}): WorkbenchReviewIssue[] {
  const issues: WorkbenchReviewIssue[] = [];
  for (const numberText of extractLikelyResultNumbers(input.assistantText)) {
    if (!input.evidenceText.includes(numberText)) {
      issues.push({
        id: `untraced-number-${input.messageId ?? "latest"}-${numberText}`,
        severity: "warning",
        code: "assistant_untraced_number",
        title: "Number is not traced to visible output",
        detail: `The assistant mentioned ${numberText}, but that exact value was not found in captured stdout/stderr or artifact names. Verify the source before using it.`,
        messageId: input.messageId,
      });
    }
  }
  return issues;
}

export function buildWorkbenchReview(_state: WorkbenchKernelState, artifacts: WorkbenchArtifactRecord[]): WorkbenchReview {
  const issues = reviewWorkbenchArtifacts(artifacts);
  return {
    generatedAt: new Date().toISOString(),
    issueCounts: countIssues(issues),
    issues,
  };
}
