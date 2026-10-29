/** CSP for SVG/HTML served from /api/files. Not the site-wide policy. */
export const DOCUMENT_SANDBOX_CSP =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export function needsDocumentSandbox(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return lower.startsWith("image/svg+xml")
    || lower.startsWith("text/html")
    || lower.startsWith("application/xhtml+xml");
}

export function applyDocumentSandbox(headers: Headers, contentType: string): void {
  if (!needsDocumentSandbox(contentType)) return;
  headers.set("Content-Security-Policy", DOCUMENT_SANDBOX_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
}

/**
 * `raw=1` is the download/bare-document path, so SVG and HTML are attachments.
 * `type=read` SVG is used as `<img>` and must stay inline — a sandbox CSP does
 * not apply to image subresources, and `Content-Disposition: attachment` would.
 */
export function contentDispositionForDocument(contentType: string, serveRaw: boolean): "attachment" | null {
  if (serveRaw && needsDocumentSandbox(contentType)) return "attachment";
  return null;
}
