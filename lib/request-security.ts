import { isIP } from "node:net";

/**
 * Host and Origin validation for the web UI.
 *
 * AnnoVibe is an agent that can read and write files. Binding it to a LAN
 * address without a password is a supported workflow, so the server cannot
 * rely on authentication alone: a malicious page can DNS-rebind its own
 * hostname to 127.0.0.1 and then talk to the API with that page's origin.
 *
 * Two independent gates, with different strengths:
 *  1. Host allow-list — loopback names, IP literals, and explicitly configured
 *     hostnames only. This is the **only** defense against DNS rebinding, so it
 *     stays mandatory whenever nothing else stops an unauthenticated caller
 *     (see `hostAllowListRequired()` in `lib/auth-config.ts`; driven by
 *     `proxy.ts`).
 *  2. Origin check for browser API requests — same-origin only. Browser-only:
 *     non-browser clients (curl, IM sidecars) send no Origin/Sec-Fetch-Site and
 *     are unaffected.
 *
 * `X-Forwarded-Host` / `X-Forwarded-Proto` are **always** honoured, for the
 * derived origin only. That is not a trust decision: this value is compared
 * against the browser-supplied `Origin`, and a client able to forge the header
 * could equally omit `Origin` / `Sec-Fetch-Site` and skip the comparison
 * entirely (a browser cannot forge either without a CORS preflight the API
 * never answers). The flag `ANNOVIBE_TRUST_PROXY_HEADERS` therefore no longer
 * affects this module — it still gates `X-Forwarded-For` for login rate
 * limiting (`lib/auth-rate-limit.ts`) and TOTP trusted IPs (`lib/auth.ts`),
 * where a forged value would actually buy something.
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

/**
 * Wildcard **bind** addresses: they describe a listening socket, never a value a
 * browser puts in `Host`.
 *
 * `annovibe -H 0.0.0.0` injects that address as `ANNOVIBE_HOSTNAME`, so without
 * this filter "bind everything" would look like "the operator configured a
 * host allow-list" and silently re-enable the Host gate with one useless entry.
 *
 * `isIP()` covers these values too, but the reason is a different one: `0.0.0.0`
 * / `::` are not "an address the gate happens to admit", they are what the CLI
 * writes when the operator named **no** host at all. Keeping the check separate
 * preserves that reason if the gate ever stops admitting IP literals.
 */
function isWildcardBindAddress(hostname: string): boolean {
  return hostname === "0.0.0.0" || hostname === "::" || hostname === "0:0:0:0:0:0:0:0";
}

/**
 * Hostnames `isApiRequestHostAllowed()` admits **unconditionally**, i.e. without
 * ever consulting the allow-list.
 *
 * None of them expresses operator intent, so counting one as "the operator
 * configured a host allow-list" would only re-tighten the default: it makes the
 * Host gate mandatory for a value no request ever needs it for. `annovibe -H
 * 192.168.1.10` behind a reverse proxy with a custom domain is the case that
 * found this — the bind address leaked into `ANNOVIBE_HOSTNAME` and the domain
 * 403'd again.
 */
function isUnconditionallyAllowedHostname(hostname: string): boolean {
  // A wildcard listen address is not a hostname a browser ever sends.
  if (isWildcardBindAddress(hostname)) return true;
  // IP literals cannot be DNS-rebound: the browser keeps the literal in `Host`.
  if (isIP(hostname) !== 0) return true;
  // `localhost` and `*.localhost` are loopback by definition.
  return isLoopbackHostname(hostname);
}

/**
 * Whether the operator named at least one usable hostname (`-H host`, or
 * `ANNOVIBE_ALLOWED_HOSTS` / `ANNOVIBE_HOSTNAME`).
 *
 * `proxy.ts` uses this to keep an explicit allow-list authoritative: anyone who
 * configured hosts gets the gate enforced even when a password is set, so this
 * change can only ever *loosen* the default, never a deliberate setup.
 * Bind addresses, IP literals and loopback names do not count — the gate already
 * admits them unconditionally (see `isUnconditionallyAllowedHostname()`).
 */
export function hasExplicitHostAllowList(): boolean {
  return configuredHostnamesFromEnvironment()
    .map((value) => normalizeConfiguredHostname(value))
    .some((hostname) => hostname !== null && !isUnconditionallyAllowedHostname(hostname));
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

/**
 * The origin this request claims to have. Forwarded headers are always
 * consulted: they only feed the same-origin comparison (see the module comment).
 */
function getRequestOrigin(request: Request): string | null {
  const requestUrl = new URL(request.url);
  const forwardedHost = firstHeaderValue(request.headers.get("x-forwarded-host"));
  const host = forwardedHost ?? request.headers.get("host");
  if (!host) return null;
  const forwardedProto = firstHeaderValue(request.headers.get("x-forwarded-proto"));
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
