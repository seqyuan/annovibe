import { NextResponse } from "next/server";
import { getRunningRpcSessionIds, getRunningSessionSubscriberCount } from "@/lib/rpc-manager";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    runningSessionIds: getRunningRpcSessionIds(),
    subscriberCount: getRunningSessionSubscriberCount(),
  });
}
