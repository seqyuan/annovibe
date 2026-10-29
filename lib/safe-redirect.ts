/**
 * Same-origin relative redirect. Rejects protocol-relative URLs, absolute
 * URLs, and backslash tricks (`/\evil`, `\\evil`) that browsers may treat
 * as a host change.
 */
export function safeRedirectTarget(value: string | null | undefined, fallback = "/"): string {
  if (!value) return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  if (value.includes("\\")) return fallback;
  return value;
}
