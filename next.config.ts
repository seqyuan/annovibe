import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The version Next inlines as `NEXT_PUBLIC_APP_VERSION`.
 *
 * This file is evaluated in one of two module systems depending on the Node
 * version, the Next version and the CLI flags: Next transpiles it to CommonJS
 * with SWC by default, while `--experimental-next-config-strip-types` (and any
 * future default) imports it as native ESM. The CommonJS-only globals must not
 * be referenced here; `import.meta.url` is the one base that is correct in
 * both (SWC rewrites it to `pathToFileURL(__filename)` for the CJS leg).
 *
 * SWC's WASM binding is a third case: it ignores
 * `module: { type: "commonjs" }` and emits ESM even on the default path. Hosts
 * where the native binding cannot load (glibc < 2.29, no musl build) take that
 * branch, so a CommonJS-only global here is fatal on startup there.
 *
 * Pure + injectable so `lib/next-config-version.test.mjs` can cover it.
 */
export function resolveAppVersion(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string,
  packageJsonPaths: readonly string[],
  fallback = "0.0.0",
): string {
  for (const value of [env.NEXT_PUBLIC_APP_VERSION, env.npm_package_version]) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  for (const path of packageJsonPaths) {
    try {
      const version = (JSON.parse(readFile(path)) as { version?: unknown } | null)?.version;
      if (typeof version === "string" && version.trim()) return version.trim();
    } catch {
      // Unreadable or not JSON — try the next candidate.
    }
  }
  return fallback;
}

const version = resolveAppVersion(process.env, (path) => readFileSync(path, "utf8"), [
  fileURLToPath(new URL("./package.json", import.meta.url)),
]);

const nextConfig: NextConfig = {
  serverExternalPackages: ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"],
  allowedDevOrigins: ['192.168.*.*'],
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
  },
  /**
   * Baseline security headers. Deliberately CSP-lite: widgets are srcdoc
   * iframes that inherit the parent CSP, and their own meta CSP allows inline
   * scripts plus four CDNs, while Next injects an inline `beforeInteractive`
   * theme bootstrap. A nonce/strict-dynamic `script-src` would break every
   * widget and the theme, so only the directives that are safe here are set.
   * See ADR-0004 (accepted risk).
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Content-Security-Policy",
            value: "base-uri 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'self'",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
