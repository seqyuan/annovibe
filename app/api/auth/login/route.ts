import { NextResponse } from "next/server";
import { verifyPassword, createAuthTokenFromConfig, getAuthCookieHeader } from "@/lib/auth";

export async function POST(req: Request) {
  try {
    const { password } = await req.json() as { password?: string };
    if (!password || typeof password !== "string") {
      return NextResponse.json({ error: "Password required" }, { status: 400 });
    }

    if (!verifyPassword(password)) {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }

    const token = await createAuthTokenFromConfig();
    const response = NextResponse.json({ success: true });
    response.headers.set("Set-Cookie", getAuthCookieHeader(token));
    return response;
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
