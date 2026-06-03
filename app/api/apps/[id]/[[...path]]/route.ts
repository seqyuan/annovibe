import { getExternalApp } from "@/lib/external-app-manager";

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

function targetUrl(req: Request, port: number, segments?: string[]): string {
  const source = new URL(req.url);
  const targetPath = segments?.length ? `/${segments.map(encodeURIComponent).join("/")}` : "/";
  return `http://127.0.0.1:${port}${targetPath}${source.search}`;
}

function rewriteLocation(value: string | null, appId: string): string | null {
  if (!value) return value;
  if (value.startsWith("/")) return `/api/apps/${encodeURIComponent(appId)}${value}`;
  try {
    const url = new URL(value);
    return `/api/apps/${encodeURIComponent(appId)}${url.pathname}${url.search}`;
  } catch {
    return value;
  }
}

async function proxy(req: Request, appId: string, segments?: string[]) {
  const app = getExternalApp(appId);
  if (!app || (app.status !== "starting" && app.status !== "running")) {
    return new Response("App is not running", { status: 404 });
  }

  const headers = new Headers(req.headers);
  for (const name of HOP_HEADERS) headers.delete(name);
  headers.delete("host");

  const method = req.method.toUpperCase();
  const upstream = await fetch(targetUrl(req, app.port, segments), {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : await req.arrayBuffer(),
    redirect: "manual",
  });

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!HOP_HEADERS.has(key.toLowerCase())) responseHeaders.set(key, value);
  });
  const location = rewriteLocation(upstream.headers.get("location"), appId);
  if (location) responseHeaders.set("location", location);
  responseHeaders.set("Cache-Control", "no-cache");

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

export async function OPTIONS(req: Request, { params }: Params) {
  const { id, path } = await params;
  return proxy(req, id, path);
}
