import { NextResponse } from "next/server";
import { mkdirSync, statSync } from "fs";
import { listProjects, removeProject, renameProject, reorderProjects, setProjectHidden, setProjectPinned, touchProject, upsertProject } from "@/lib/projects";

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const includeHidden = url.searchParams.get("includeHidden") === "1";
    const projects = await listProjects({ includeHidden });
    return NextResponse.json({ projects });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown; name?: unknown; create?: unknown };
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    const cwd = body.cwd.trim();
    if (body.create === true) {
      mkdirSync(cwd, { recursive: true });
    }
    if (!isDirectory(cwd)) {
      return NextResponse.json({ error: "Project path must be an existing directory" }, { status: 400 });
    }
    const project = upsertProject(cwd, {
      name: typeof body.name === "string" ? body.name : undefined,
      hidden: false,
    });
    return NextResponse.json({ ok: true, project });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown; name?: unknown; touch?: unknown; pinned?: unknown; hidden?: unknown; order?: unknown };
    if (Array.isArray(body.order)) {
      const order = body.order.filter((value): value is string => typeof value === "string" && !!value.trim());
      if (order.length === 0) {
        return NextResponse.json({ error: "order is required" }, { status: 400 });
      }
      reorderProjects(order);
      const projects = await listProjects();
      return NextResponse.json({ ok: true, projects });
    }
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (body.touch === true) {
      touchProject(body.cwd);
    } else if (typeof body.hidden === "boolean") {
      setProjectHidden(body.cwd, body.hidden);
    } else if (typeof body.pinned === "boolean") {
      setProjectPinned(body.cwd, body.pinned);
    } else {
      if (typeof body.name !== "string") {
        return NextResponse.json({ error: "name is required" }, { status: 400 });
      }
      renameProject(body.cwd, body.name);
    }
    const projects = await listProjects();
    return NextResponse.json({ ok: true, projects });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown };
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    removeProject(body.cwd);
    const projects = await listProjects();
    return NextResponse.json({ ok: true, projects });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
