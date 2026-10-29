import { NextResponse } from "next/server";
import { authStatusFromState, readAuthConfigState } from "@/lib/auth-config";

export async function GET() {
  return NextResponse.json(authStatusFromState(readAuthConfigState()));
}
