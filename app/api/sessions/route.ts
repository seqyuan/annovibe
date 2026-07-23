import { NextRequest, NextResponse } from "next/server";
import { listAllSessions, listSessionsByCwds } from "@/lib/session-reader";
import { getRunningRpcSessionIds } from "@/lib/rpc-manager";
import {
  getCachedSessionList,
  setCachedSessionList,
  invalidateSessionListCache,
} from "@/lib/session-list-cache";

export async function GET(request: NextRequest) {
  try {
    const runningSessionIds = getRunningRpcSessionIds();

    // ?cwds=cwd1,cwd2 — batch query for sidebar initial load
    const cwdsParam = request.nextUrl.searchParams.get("cwds");
    if (cwdsParam) {
      const cwds = cwdsParam.split(",").map((c) => decodeURIComponent(c.trim())).filter(Boolean);
      if (cwds.length > 0) {
        const sessions = await listSessionsByCwdsCached(cwds);
        return NextResponse.json({ sessions, runningSessionIds });
      }
      const sessions = await listAllSessions();
      return NextResponse.json({ sessions, runningSessionIds });
    }

    // ?cwd=/path — single project (with cache)
    const cwdParam = request.nextUrl.searchParams.get("cwd");
    if (cwdParam) {
      const cwd = decodeURIComponent(cwdParam);
      const cached = getCachedSessionList(cwd);
      if (cached) {
        return NextResponse.json({ sessions: cached, runningSessionIds });
      }
      const sessions = await listSessionsByCwds([cwd]);
      setCachedSessionList(cwd, sessions);
      return NextResponse.json({ sessions, runningSessionIds });
    }

    // No filter: load all
    const sessions = await listAllSessions();
    return NextResponse.json({ sessions, runningSessionIds });
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500 }
    );
  }
}

/**
 * Like listSessionsByCwds but tries per-cwd cache first.
 */
async function listSessionsByCwdsCached(cwds: string[]): Promise<import("@/lib/session-reader").SessionInfo[]> {
  const missCwds: string[] = [];
  const results: Map<string, import("@/lib/session-reader").SessionInfo[]> = new Map();

  for (const cwd of cwds) {
    const cached = getCachedSessionList(cwd);
    if (cached) {
      results.set(cwd, cached);
    } else {
      missCwds.push(cwd);
    }
  }

  if (missCwds.length > 0) {
    const freshSessions = await listSessionsByCwds(missCwds);
    // Group by cwd and cache
    const byCwd = new Map<string, typeof freshSessions>();
    for (const s of freshSessions) {
      const list = byCwd.get(s.cwd);
      if (list) list.push(s);
      else byCwd.set(s.cwd, [s]);
    }
    for (const [cwd, sessions] of byCwd) {
      setCachedSessionList(cwd, sessions);
      results.set(cwd, sessions);
    }
  }

  return Array.from(results.values()).flat();
}
