/**
 * Gateway token verification for IM API routes.
 */
import { NextRequest } from "next/server";
import { readGatewayState } from "./config";

export function verifyGatewayToken(request: NextRequest): boolean {
  const state = readGatewayState();
  const expectedToken = state?.token?.trim();
  if (!expectedToken) return false;

  const authHeader = request.headers.get("authorization");
  if (!authHeader) return false;

  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch) return false;

  return bearerMatch[1].trim() === expectedToken;
}
