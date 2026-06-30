/**
 * Gateway token verification for IM API routes.
 */
import { NextRequest } from "next/server";
import { readGatewayState } from "./config";

export function isLocalHostRequest(request: Request): boolean {
  try {
    const hostname = new URL(request.url).hostname.toLowerCase();
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
  } catch {
    // ignore malformed URLs
  }

  const host = (request.headers.get("host") ?? "").split(":")[0]?.toLowerCase() ?? "";
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;

  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return false;
  const first = forwarded.split(",")[0]?.trim();
  return first === "127.0.0.1" || first === "::1";
}

/** Verify gateway token or allow localhost without token. */
export function verifyGatewayToken(request: NextRequest): boolean {
  const state = readGatewayState();
  const expectedToken = state?.token?.trim();
  if (!expectedToken) {
    // No token configured yet — allow localhost so the gateway can sync one
    return isLocalHostRequest(request);
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader) return false;

  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch) return false;

  return bearerMatch[1].trim() === expectedToken;
}
