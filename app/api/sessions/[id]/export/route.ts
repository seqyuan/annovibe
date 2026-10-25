import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { resolveSessionPath } from "@/lib/session-reader";
import { apiErrorResponse } from "@/lib/api-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ExportHtmlModule = {
  exportFromFile: (inputPath: string, outputPath: string) => Promise<string>;
};

// Bundlers rewrite `import(variable)` into a module context. Build the import
// at runtime so the SDK's ESM entry (outside the Next bundle) can be loaded.
const importModule = new Function("specifier", "return import(specifier)") as
  (specifier: string) => Promise<unknown>;

let exporterPromise: Promise<ExportHtmlModule | null> | null = null;

async function loadExporter(): Promise<ExportHtmlModule | null> {
  if (!exporterPromise) {
    exporterPromise = (async () => {
      try {
        const exporterPath = join(getPackageDir(), "dist", "core", "export-html", "index.js");
        return await importModule(pathToFileURL(exporterPath).href) as ExportHtmlModule;
      } catch (error) {
        console.error("[annovibe] session export module unavailable:", error instanceof Error ? error.message : error);
        return null;
      }
    })();
  }
  return exporterPromise;
}

function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7E]|["\\;\r\n]/g, "_") || "session.html";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}

// GET /api/sessions/[id]/export — download a standalone HTML transcript.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const exporter = await loadExporter();
    if (!exporter) {
      return NextResponse.json({ error: "Session export is unavailable in this pi version" }, { status: 501 });
    }

    const outputPath = join(tmpdir(), `annovibe-export-${randomUUID()}.html`);
    let html: string;
    try {
      await exporter.exportFromFile(filePath, outputPath);
      html = readFileSync(outputPath, "utf8");
    } finally {
      try { rmSync(outputPath, { force: true }); } catch { /* ignore */ }
    }

    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "session";
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": contentDisposition(`annovibe-session-${safeId}.html`),
        "Cache-Control": "no-store",
        "Content-Security-Policy": "frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      },
    });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/sessions/[id]/export" });
  }
}
