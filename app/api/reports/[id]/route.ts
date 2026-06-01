import { NextResponse } from "next/server";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { buildSessionContext, resolveSessionPath } from "@/lib/session-reader";
import {
  applyReportUpdate,
  generateReportFromSession,
  readReport,
  writeReport,
  type AnalysisReport,
  type AnalysisReportUpdate,
} from "@/lib/report-store";

export const dynamic = "force-dynamic";

function getSessionTitle(sm: SessionManager, sessionId: string): string {
  const name = sm.getSessionName();
  if (name) return name;
  const header = sm.getHeader();
  return header?.id === sessionId ? "Analysis Report" : "Analysis Report";
}

async function loadSession(sessionId: string): Promise<{
  sm: SessionManager;
  cwd: string;
  title: string;
  report: AnalysisReport;
}> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) throw new Error("Session not found");
  const sm = SessionManager.open(filePath);
  const cwd = sm.getHeader()?.cwd ?? "";
  const title = getSessionTitle(sm, sessionId);
  const report = readReport(sessionId, cwd, title);
  return { sm, cwd, title, report };
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const { report } = await loadSession(id);
    return NextResponse.json({ report });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: message === "Session not found" ? 404 : 500 });
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const body = await req.json() as { report?: AnalysisReport };
    if (!body.report || typeof body.report !== "object") {
      return NextResponse.json({ error: "report is required" }, { status: 400 });
    }
    const { cwd, title } = await loadSession(id);
    const report = writeReport({
      ...body.report,
      schemaVersion: 1,
      sessionId: id,
      cwd,
      title: body.report.title || title,
    });
    return NextResponse.json({ report });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: message === "Session not found" ? 404 : 500 });
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const body = await req.json().catch(() => ({})) as { action?: string; update?: AnalysisReportUpdate; updateKey?: string; leafId?: string | null; topic?: string };
    const { sm, title, report } = await loadSession(id);
    const action = body.action ?? "generate";
    if (action === "apply_update") {
      if (!body.update || typeof body.update !== "object") {
        return NextResponse.json({ error: "update is required" }, { status: 400 });
      }
      const saved = writeReport(applyReportUpdate(report, body.update, typeof body.updateKey === "string" ? body.updateKey : undefined));
      return NextResponse.json({ report: saved });
    }

    if (action !== "generate") {
      return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
    }

    const entries = sm.getEntries() as never;
    const context = buildSessionContext(entries, body.leafId === undefined ? sm.getLeafId() : body.leafId);
    const generated = generateReportFromSession({ report, context, sessionTitle: title, topic: body.topic });
    const saved = writeReport(generated);
    return NextResponse.json({ report: saved });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: message === "Session not found" ? 404 : 500 });
  }
}
