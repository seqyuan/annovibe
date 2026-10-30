import { NextResponse } from "next/server";
import { statSync } from "fs";
import { listAllSessions } from "@/lib/session-reader";
import type { SessionEntry, SessionInfo } from "@/lib/types";
import type { TextContent } from "@/lib/types";
import { apiErrorResponse } from "@/lib/api-error";
import { shouldSkipSearchFile, shouldStopSearch } from "@/lib/search-budget";
import { readSearchSessionFile } from "@/lib/search-session-read";

interface SearchMatch {
  entryId: string;
  role: "user" | "assistant";
  timestamp: string;
  snippet: string;
}

interface SearchGroup {
  session: SessionInfo;
  matches: SearchMatch[];
  matchCount: number;
}

const MAX_RESULTS = 80;
const MAX_MATCHES_PER_SESSION = 8;

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isTextContent(block: unknown): block is TextContent {
  return !!block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string";
}

function extractVisibleText(entry: SessionEntry): { role: "user" | "assistant"; text: string } | null {
  if (entry.type !== "message") return null;
  const { message } = entry;
  if (message.role !== "user" && message.role !== "assistant") return null;

  const content = message.content;
  if (typeof content === "string") {
    return { role: message.role, text: normalizeText(content) };
  }

  if (!Array.isArray(content)) return null;
  const text = (content as unknown[])
    .filter(isTextContent)
    .map((block: TextContent) => block.text)
    .join(" ");
  return { role: message.role, text: normalizeText(text) };
}

function buildSnippet(text: string, query: string): string {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const index = lowerText.indexOf(lowerQuery);
  if (index < 0) return text.slice(0, 180);

  const start = Math.max(0, index - 70);
  const end = Math.min(text.length, index + query.length + 110);
  const prefix = start > 0 ? "... " : "";
  const suffix = end < text.length ? " ..." : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = normalizeText(url.searchParams.get("q") ?? "");
    const scope = url.searchParams.get("scope") === "current" ? "current" : "all";
    const cwd = url.searchParams.get("cwd");

    if (query.length < 2) {
      return NextResponse.json({
        results: [],
        totalMatches: 0,
        truncated: false,
        scannedSessions: 0,
        skippedLarge: 0,
      });
    }

    const sessions = (await listAllSessions())
      .filter((session) => scope !== "current" || !cwd || session.cwd === cwd)
      .sort((a, b) => b.modified.localeCompare(a.modified));

    const results: SearchGroup[] = [];
    let totalMatches = 0;
    let truncated = false;
    let scannedSessions = 0;
    let skippedLarge = 0;
    const startedAt = Date.now();

    for (const session of sessions) {
      if (totalMatches >= MAX_RESULTS || shouldStopSearch({
        startedAt,
        now: Date.now(),
        scannedSessions,
      })) {
        truncated = true;
        break;
      }

      let sizeBytes = 0;
      try {
        sizeBytes = statSync(session.path).size;
      } catch {
        continue;
      }
      if (shouldSkipSearchFile({ scope, sizeBytes })) {
        skippedLarge += 1;
        continue;
      }

      // `scannedSessions` counts sessions already *read*, so capture it before
      // this file is added: passing the incremented value made the 200th
      // session stop on its very first chunk (it looked like 200 were done).
      const scannedBefore = scannedSessions;
      scannedSessions += 1;
      const matches: SearchMatch[] = [];
      let sessionMatchCount = 0;

      try {
        const scanned = readSearchSessionFile(session.path, {
          startedAt,
          now: () => Date.now(),
          scannedSessions: scannedBefore,
        });
        if (scanned.stopped) truncated = true;
        for (const raw of scanned.entries) {
          const entry = raw as SessionEntry;
          const visible = extractVisibleText(entry);
          if (!visible?.text) continue;
          if (!visible.text.toLowerCase().includes(query.toLowerCase())) continue;

          sessionMatchCount += 1;
          if (matches.length < MAX_MATCHES_PER_SESSION && totalMatches < MAX_RESULTS) {
            matches.push({
              entryId: entry.id,
              role: visible.role,
              timestamp: entry.timestamp,
              snippet: buildSnippet(visible.text, query),
            });
            totalMatches += 1;
          } else {
            truncated = true;
          }
        }
      } catch {
        continue;
      }

      if (matches.length > 0) {
        results.push({ session, matches, matchCount: sessionMatchCount });
      }
    }

    return NextResponse.json({
      results,
      totalMatches,
      truncated,
      scannedSessions,
      skippedLarge,
    });
  } catch (error) {
    return apiErrorResponse(error, { context: "GET /api/search" });
  }
}
