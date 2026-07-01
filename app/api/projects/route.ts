import { NextRequest, NextResponse } from "next/server";
import { mkdirSync, statSync } from "fs";
import {
  listProjects,
  upsertProject,
  renameProject,
  removeProject,
  touchProject,
  setProjectPinned,
  reorderProjects,
} from "@/lib/projects";

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  try {
    const includeSessions = request.nextUrl.searchParams.get("sessions") !== "false";
    const projects = await listProjects({ includeSessions });
    return NextResponse.json({ projects });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: unknown; create?: unknown };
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
    const project = upsertProject(cwd, {});
    const projects = await listProjects();
    return NextResponse.json({ ok: true, project, projects });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json() as {
      cwd?: unknown;
      name?: unknown;
      touch?: unknown;
      pinned?: unknown;
      order?: unknown;
    };

    if (Array.isArray(body.order)) {
      const order = body.order.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
      reorderProjects(order);
      const projects = await listProjects();
      return NextResponse.json({ ok: true, projects });
    }

    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }

    if (body.touch === true) {
      touchProject(body.cwd);
    } else if (typeof body.name === "string") {
      renameProject(body.cwd, body.name);
    } else if (typeof body.pinned === "boolean") {
      setProjectPinned(body.cwd, body.pinned);
    } else {
      return NextResponse.json({ error: "No valid update fields provided" }, { status: 400 });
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
