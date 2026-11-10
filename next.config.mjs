import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Annovibe's Next config — plain ESM, deliberately.
 *
 * Next routes *only* `next.config.ts` through SWC (`next/dist/server/config.js`
 * → `build/next-config-ts/transpile-config.js` → `loadBindings()`). The native
 * SWC binary shipped with `next` (`@next/swc-linux-x64-gnu`) needs glibc >=
 * 2.30: below that the require throws `version 'GLIBC_2.29' not found` and Next
 * falls back to `@next/swc-wasm-nodejs`, which the next package does **not**
 * publish (`files` has no `wasm/`) — it is downloaded from the registry on the
 * first start. An offline host could therefore not start at all, and even an
 * online one paid a 30 MB download plus a wall of load-failure warnings for
 * one config transpile.
 *
 * A `.mjs` config is loaded with a plain `import()` on every host: no SWC, no
 * binding probe, no network. **Never rename this file back to `.ts`** — that
 * single rename re-introduces the glibc dependency
 * (`lib/next-config-version.test.mjs` fails if a `next.config.ts` reappears).
 *
 * Everything here must survive being started from an arbitrary working
 * directory (the npm package runs from `$(npm root -g)`), so the package is
 * located through `import.meta.url`; `__dirname` / `__filename` /
 * `process.cwd()` are banned outside comments by the same test.
 */

/**
 * The version Next inlines as `NEXT_PUBLIC_APP_VERSION`.
 *
 * Pure + injectable so `lib/next-config-version.test.mjs` can cover it.
 *
 * @param {Record<string, string | undefined>} env
 * @param {(path: string) => string} readFile
 * @param {readonly string[]} packageJsonPaths
 * @param {string} [fallback]
 * @returns {string}
 */
export function resolveAppVersion(env, readFile, packageJsonPaths, fallback = "0.0.0") {
  for (const value of [env.NEXT_PUBLIC_APP_VERSION, env.npm_package_version]) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  for (const path of packageJsonPaths) {
    try {
      const version = JSON.parse(readFile(path))?.version;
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

/** @type {import("next").NextConfig} */
const nextConfig = {
  serverExternalPackages: ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai"],
  allowedDevOrigins: ["192.168.*.*"],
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
