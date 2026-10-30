import { isIP } from "node:net";

/**
 * Host and Origin validation for the web UI.
 *
 * AnnoVibe is an agent that can read and write files. Binding it to a LAN
 * address without a password is a supported workflow, so the server cannot
 * rely on authentication alone: a malicious page can DNS-rebind its own
 * hostname to 127.0.0.1 and then talk to the API with that page's origin.
 *
 * Two independent gates:
 *  1. Host allow-list — loopback names, IP literals, and explicitly configured
 *     hostnames only.
 *  2. Origin check for browser API requests — same-origin only.
 *
 * Non-browser clients (curl, IM sidecars) send no Origin/Sec-Fetch-Site and
 * are unaffected by the second gate.
 */

function normalizeHostname(value: string): string {
  const unbracketed = value.startsWith("[") && value.endsWith("]")
    ? value.slice(1, -1)
    : value;
  return unbracketed.toLowerCase().replace(/\.$/, "");
}

function hostnameFromAuthority(value: string): string | null {
  if (!value || /[\s/@\\]/.test(value)) return null;
  try {
    const parsed = new URL(`http://${value}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return normalizeHostname(parsed.hostname);
  } catch {
    return null;
  }
}

function normalizeConfiguredHostname(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return isIP(trimmed) ? normalizeHostname(trimmed) : hostnameFromAuthority(trimmed);
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost");
}

function configuredHostnamesFromEnvironment(): string[] {
  return [
    process.env.ANNOVIBE_HOSTNAME,
    process.env.PI_WEB_HOSTNAME,
    ...(process.env.ANNOVIBE_ALLOWED_HOSTS?.split(",") ?? []),
    ...(process.env.PI_WEB_ALLOWED_HOSTS?.split(",") ?? []),
  ].filter((value): value is string => Boolean(value?.trim()));
}

function canonicalOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function firstHeaderValue(value: string | null): string | undefined {
  return value?.split(",")[0]?.trim() || undefined;
}

const TRUST_PROXY_HEADERS_RE = /^(1|true|yes|on)$/i;

function trustForwardedOriginHeaders(): boolean {
  return TRUST_PROXY_HEADERS_RE.test(process.env.ANNOVIBE_TRUST_PROXY_HEADERS ?? "");
}

function getRequestOrigin(request: Request): string | null {
  const requestUrl = new URL(request.url);
  const trustForwarded = trustForwardedOriginHeaders();
  const forwardedHost = trustForwarded
    ? firstHeaderValue(request.headers.get("x-forwarded-host"))
    : undefined;
  const host = forwardedHost ?? request.headers.get("host");
  if (!host) return null;
  const forwardedProto = trustForwarded
    ? firstHeaderValue(request.headers.get("x-forwarded-proto"))
    : undefined;
  const proto = forwardedProto ?? requestUrl.protocol.replace(/:$/, "");
  return canonicalOrigin(`${proto}://${host}`);
}

/**
 * Only trust local names, IP literals, or the hostname explicitly selected by
 * the operator. IP literals preserve LAN access but cannot be DNS-rebound
 * because the browser keeps the literal address in the Host header.
 */
export function isApiRequestHostAllowed(
  request: Request,
  configuredHostnames = configuredHostnamesFromEnvironment(),
): boolean {
  const host = request.headers.get("host");
  const hostname = host ? hostnameFromAuthority(host) : null;
  if (!hostname) return false;
  if (isLoopbackHostname(hostname) || isIP(hostname)) return true;

  return configuredHostnames.some(
    (configured) => normalizeConfiguredHostname(configured) === hostname,
  );
}

/** Reject browser cross-site API requests while preserving non-browser clients. */
export function isApiRequestOriginAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site") return false;
  if (!origin) return true;

  const requestOrigin = getRequestOrigin(request);
  return requestOrigin !== null && canonicalOrigin(origin) === requestOrigin;
}

export function shouldCheckApiRequestOrigin(request: Request): boolean {
  return request.headers.has("origin") || request.headers.has("sec-fetch-site");
}

export function isApiRequestAllowed(
  request: Request,
  configuredHostnames = configuredHostnamesFromEnvironment(),
): boolean {
  if (!isApiRequestHostAllowed(request, configuredHostnames)) return false;
  return !shouldCheckApiRequestOrigin(request) || isApiRequestOriginAllowed(request);
}

export function hasJsonContentType(request: Request): boolean {
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json"
    || Boolean(mediaType?.startsWith("application/") && mediaType.endsWith("+json"));
}
