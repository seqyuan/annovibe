import { NextResponse } from "next/server";

// Proxy to v2 server which has worker connection
const V2_URL = process.env.V2_API_URL || "http://127.0.0.1:30143";

export async function GET() {
  try {
    const res = await fetch(`${V2_URL}/api/projects`, {
      headers: { "X-Internal-Token": "openvibe-v2-secret-2026" },
    });
    const data = await res.json();
    if (data.ok && data.data?.projects) {
      // Map worker projects to annovibe ProjectInfo format
      // cwd maps to the worker's absolute path; name is the display name
      const projects = (data.data.projects || []).map((p: { id: string; name: string; path: string; description?: string; displayRoot?: string }) => ({
        cwd: p.path,
        name: p.name,
        description: p.description || "",
        displayRoot: p.displayRoot || data.data.displayRoot || "workdir://",
        hidden: false,
        lastAccessed: null,
        created: null,
        chatCount: 0,
        pinned: false,
      }));
      return NextResponse.json({ projects, displayRoot: data.data.displayRoot || "workdir://" });
    }
    return NextResponse.json({ projects: [], displayRoot: "workdir://" });
  } catch {
    return NextResponse.json({ projects: [], error: "v2 server unreachable", displayRoot: "workdir://" });
  }
}
