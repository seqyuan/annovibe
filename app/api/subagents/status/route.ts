import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getPiSubagentsStatus } from "@/lib/subagents";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getPiSubagentsStatus(getAgentDir()));
}
