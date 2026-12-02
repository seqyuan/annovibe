/**
 * Gateway token verification for IM API routes.
 *
 * The gateway runs as a child of the `annovibe` supervisor on the same machine
 * and shares `~/.pi/agent/im/gateway.json`. Trust comes from that shared secret
 * only — never from the request's Host header or `X-Forwarded-For`, both of
 * which a remote client can set freely.
 */
import type { NextRequest } from "next/server";
import { readGatewayState } from "./config.ts";
import { constantTimeEqual } from "../auth-token.ts";

function expectedGatewayToken(): string {
  const fromEnv = process.env.ANNOVIBE_GATEWAY_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const state = readGatewayState();
  return state?.token?.trim() ?? "";
}

/** Verify the gateway bearer token. No configured token means "deny". */
export function verifyGatewayToken(request: NextRequest): boolean {
  const expected = expectedGatewayToken();
  if (!expected) return false;

  const authHeader = request.headers.get("authorization");
  if (!authHeader) return false;

  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch?.[1]) return false;

  return constantTimeEqual(bearerMatch[1].trim(), expected);
}
