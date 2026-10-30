export const GATEWAY_TOKEN_PREFIX_LENGTH = 8;

export function publicGatewayTokenView(token: string | null | undefined): {
  gatewayConfigured: boolean;
  gatewayTokenPrefix: string | null;
} {
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (!trimmed) {
    return { gatewayConfigured: false, gatewayTokenPrefix: null };
  }
  return {
    gatewayConfigured: true,
    gatewayTokenPrefix: trimmed.slice(0, GATEWAY_TOKEN_PREFIX_LENGTH),
  };
}
