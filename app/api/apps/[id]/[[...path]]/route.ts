import {
  getExternalApp,
  waitForExternalAppReady,
  type ExternalAppInstance,
} from "@/lib/external-app-manager";
import { appProxyUnavailableMessage } from "@/lib/api-error-message";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; path?: string[] }> };

const HOP_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Credentials of the Annovibe origin. The local app is a separate trust domain:
 * forwarding these would hand it a session/internal token it never earned.
 */
const CREDENTIAL_HEADERS = [
  "cookie",
  "authorization",
  "x-annovibe-internal-token",
];

const REWRITABLE_CONTENT_TYPES = [
  "text/html",
  "application/javascript",
  "text/javascript",
  "application/json",
  "text/css",
  "application/manifest+json",
];

function appBase(appId: string): string {
  return `/api/apps/${encodeURIComponent(appId)}`;
}

function targetUrl(req: Request, port: number, segments?: string[]): string {
  const source = new URL(req.url);
  const targetPath = segments?.length ? `/${segments.map(encodeURIComponent).join("/")}` : "/";
  return `http://127.0.0.1:${port}${targetPath}${source.search}`;
}

function rewriteLocation(value: string | null, appId: string): string | null {
  if (!value) return value;
  if (value.startsWith("/")) return `${appBase(appId)}${value}`;
  try {
    const url = new URL(value);
    return `${appBase(appId)}${url.pathname}${url.search}`;
  } catch {
    return value;
  }
}

function isRewritableResponse(contentType: string | null): boolean {
  const lower = (contentType ?? "").toLowerCase();
  return REWRITABLE_CONTENT_TYPES.some((type) => lower.includes(type));
}

function rewriteH5adexpText(text: string, appId: string): string {
  const base = appBase(appId);
  return text
    .replace(/(["'(`])\/api\//g, `$1${base}/api/`)
    .replace(/(["'`])\/api(["'`])/g, `$1${base}/api$2`)
    .replace(/(["'(`])\/static\//g, `$1${base}/static/`)
    .replace(/(["'(`])\/serviceworker\.js/g, `$1${base}/serviceworker.js`)
    .replace(/(["'(`])\/service-worker\.js/g, `$1${base}/service-worker.js`)
    .replace(/(["'(`])\/manifest\.json/g, `$1${base}/manifest.json`)
    .replace(/(["'(`])\/favicon\.ico/g, `$1${base}/favicon.ico`)
    .replace(/(["'(`])\/logo192\.png/g, `$1${base}/logo192.png`)
    .replace(/url\((['"]?)\/static\//g, `url($1${base}/static/`)
    .replace(/n\.p="\//g, `n.p="${base}/`);
}

function hardenHeaders(headers: Headers, app: ExternalAppInstance): void {
  if (app.appType !== "h5adexp") return;
  headers.delete("content-security-policy");
  headers.delete("x-frame-options");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
}

function appUnavailable(app: ExternalAppInstance | null, message: string): Response {
  return new Response(message, {
    status: 503,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
      "Retry-After": "1",
      ...(app?.appType === "h5adexp" ? {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      } : {}),
    },
  });
}

async function proxy(req: Request, appId: string, segments?: string[]) {
  const app = getExternalApp(appId);
  if (!app) {
    return new Response("App is not running", { status: 404 });
  }
  if (app.status !== "starting" && app.status !== "running") {
    return new Response("App is not running", { status: 404 });
  }
  if (app.appType === "h5adexp" && app.status === "starting" && !await waitForExternalAppReady(app, 15_000)) {
    return appUnavailable(app, app.error ?? `${app.title} is still starting.`);
  }

  const headers = new Headers(req.headers);
  for (const name of HOP_HEADERS) headers.delete(name);
  headers.delete("host");
  for (const name of CREDENTIAL_HEADERS) headers.delete(name);

  const method = req.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await req.arrayBuffer();
  let upstream: Response;
  try {
    upstream = await fetch(targetUrl(req, app.port, segments), {
      method,
      headers,
      body,
      redirect: "manual",
    });
  } catch (error) {
    if (app.appType === "h5adexp" && await waitForExternalAppReady(app, 2_000)) {
      upstream = await fetch(targetUrl(req, app.port, segments), {
        method,
        headers,
        body,
        redirect: "manual",
      });
    } else {
      console.error("[api] /api/apps/[id] upstream failed", error);
      return appUnavailable(app, appProxyUnavailableMessage());
    }
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!HOP_HEADERS.has(key.toLowerCase())) responseHeaders.set(key, value);
  });
  const location = rewriteLocation(upstream.headers.get("location"), appId);
  if (location) responseHeaders.set("location", location);
  responseHeaders.set("Cache-Control", "no-cache");
  hardenHeaders(responseHeaders, app);

  if (app.appType === "h5adexp" && isRewritableResponse(upstream.headers.get("content-type"))) {
    responseHeaders.delete("content-length");
    return new Response(rewriteH5adexpText(await upstream.text(), appId), {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export async function GET(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}

export async function HEAD(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}

export async function POST(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}

export async function PUT(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}

export async function PATCH(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}

export async function DELETE(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}

export async function OPTIONS(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}
