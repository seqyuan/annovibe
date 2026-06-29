import type { FileDiffLine } from "@/components/FileViewerParts";

/**
 * Parse a unified diff string into FileDiffLine[] for rendering.
 * Handles both standard unified diff and simple +/- prefixed output.
 */
export function parseUnifiedDiff(diffText: string): {
  lines: FileDiffLine[];
  filePath: string | null;
} {
  const raw = diffText.split("\n");
  const lines: FileDiffLine[] = [];
  let filePath: string | null = null;
  let lineNo = 1;

  for (const rawLine of raw) {
    // Detect file path from --- or +++ headers
    const fileMatch = /^\+\+\+ [ab]\/(.+)/.exec(rawLine);
    if (fileMatch) {
      filePath = fileMatch[1];
      continue;
    }

    // Detect @@ hunk headers
    if (/^@@ /.test(rawLine)) {
      const hunkMatch = /@@ -\d+(?:,\d+)? \+(\d+)/.exec(rawLine);
      if (hunkMatch) {
        lineNo = parseInt(hunkMatch[1], 10);
      }
      continue;
    }

    // Skip --- line
    if (/^--- /.test(rawLine)) continue;

    // Diff lines
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      lines.push({ type: "added", text: rawLine.slice(1), lineNo: lineNo++ });
    } else if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
      lines.push({ type: "removed", text: rawLine.slice(1), lineNo: 0 });
    } else if (rawLine.startsWith(" ")) {
      lines.push({ type: "unchanged", text: rawLine.slice(1), lineNo: lineNo++ });
    } else {
      // Treat as unchanged context
      lines.push({ type: "unchanged", text: rawLine, lineNo: lineNo++ });
    }
  }

  return { lines, filePath };
}
