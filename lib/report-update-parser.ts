import type { AnalysisReportUpdate } from "@/lib/report-store";

export interface ParsedReportUpdate {
  update: AnalysisReportUpdate;
  raw: string;
}

const REPORT_FENCE_RE = /```(?:analysis-report-update|report-update)\s*\n([\s\S]*?)```/gi;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeStatus(value: unknown): AnalysisReportUpdate["status"] | undefined {
  if (value === "draft" || value === "verified" || value === "outdated" || value === "needs_review") return value;
  if (value === "needs review") return "needs_review";
  return undefined;
}

function normalizeAction(value: unknown): AnalysisReportUpdate["action"] | undefined {
  return value === "replace" ? "replace" : value === "append" ? "append" : undefined;
}

function parseUpdate(rawJson: string): AnalysisReportUpdate | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!isRecord(parsed)) return null;
    return {
      topic: typeof parsed.topic === "string" ? parsed.topic : undefined,
      section: typeof parsed.section === "string" ? parsed.section : undefined,
      action: normalizeAction(parsed.action),
      status: normalizeStatus(parsed.status),
      markdown: typeof parsed.markdown === "string" ? parsed.markdown : undefined,
      sources: Array.isArray(parsed.sources) ? parsed.sources as AnalysisReportUpdate["sources"] : undefined,
      invalidates: Array.isArray(parsed.invalidates)
        ? parsed.invalidates.filter((item): item is string => typeof item === "string")
        : undefined,
      note: typeof parsed.note === "string" ? parsed.note : undefined,
    };
  } catch {
    return null;
  }
}

export function parseReportUpdates(content: string): ParsedReportUpdate[] {
  const updates: ParsedReportUpdate[] = [];
  for (const match of content.matchAll(REPORT_FENCE_RE)) {
    const raw = match[0];
    const body = match[1]?.trim() ?? "";
    const update = parseUpdate(body);
    if (update) updates.push({ update, raw });
  }
  return updates;
}

export function stripReportUpdateFences(content: string): string {
  return content
    .replace(REPORT_FENCE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function hasReportUpdateFence(content: string): boolean {
  REPORT_FENCE_RE.lastIndex = 0;
  return REPORT_FENCE_RE.test(content);
}
