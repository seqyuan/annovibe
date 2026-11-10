import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const {
  DOCUMENT_SANDBOX_CSP,
  applyDocumentSandbox,
  contentDispositionForDocument,
  needsDocumentSandbox,
} = await import("./file-response-security.ts");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("svg, html, and xhtml need a document sandbox", () => {
  assert.equal(needsDocumentSandbox("image/svg+xml"), true);
  assert.equal(needsDocumentSandbox("image/svg+xml; charset=utf-8"), true);
  assert.equal(needsDocumentSandbox("text/html"), true);
  assert.equal(needsDocumentSandbox("text/html; charset=utf-8"), true);
  assert.equal(needsDocumentSandbox("TEXT/HTML"), true);
  assert.equal(needsDocumentSandbox("application/xhtml+xml"), true);
  assert.equal(needsDocumentSandbox("application/xhtml+xml; charset=utf-8"), true);
  assert.equal(needsDocumentSandbox("text/plain"), false);
  assert.equal(needsDocumentSandbox("text/plain; charset=utf-8"), false);
  assert.equal(needsDocumentSandbox("image/png"), false);
  assert.equal(needsDocumentSandbox("application/pdf"), false);
});

test("applyDocumentSandbox sets CSP and nosniff only for documents", () => {
  const svg = new Headers();
  applyDocumentSandbox(svg, "image/svg+xml");
  assert.equal(svg.get("Content-Security-Policy"), DOCUMENT_SANDBOX_CSP);
  assert.equal(svg.get("X-Content-Type-Options"), "nosniff");
  assert.equal(svg.get("Content-Disposition"), null);

  const png = new Headers();
  applyDocumentSandbox(png, "image/png");
  assert.equal(png.get("Content-Security-Policy"), null);
  assert.equal(png.get("X-Content-Type-Options"), null);
});

test("raw documents download; inline svg previews do not", () => {
  assert.equal(contentDispositionForDocument("image/svg+xml", false), null);
  assert.equal(contentDispositionForDocument("image/svg+xml", true), "attachment");
  assert.equal(contentDispositionForDocument("text/html; charset=utf-8", true), "attachment");
  assert.equal(contentDispositionForDocument("application/xhtml+xml", true), "attachment");
  assert.equal(contentDispositionForDocument("image/png", true), null);
  assert.equal(contentDispositionForDocument("text/plain; charset=utf-8", true), null);
});

test("file route sandboxes streamed documents and leaves the global CSP alone", () => {
  const route = readFileSync(join(root, "app/api/files/[...path]/route.ts"), "utf8");
  assert.match(route, /applyDocumentSandbox\(headers, contentType\)/);
  assert.match(route, /contentDispositionForDocument\(contentType, serveRaw\)/);

  const config = readFileSync(join(root, "next.config.mjs"), "utf8");
  assert.match(config, /base-uri 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'self'/);
  assert.equal(config.includes("default-src"), false);
  assert.equal(config.includes("sandbox"), false);
});
