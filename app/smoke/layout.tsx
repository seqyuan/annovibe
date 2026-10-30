import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { SmokeEnvProvider } from "./SmokeEnv";

/**
 * The smoke pages are fixtures for `scripts/ui-smoke.mjs`, not product surface.
 * Gate the whole segment (including `/smoke/session-stream`) behind an explicit
 * env flag so a published build answers 404 by default.
 *
 * `force-dynamic` is required: without it `next build` (which does not set the
 * flag) would bake a static 404 and `next start` could never serve the page.
 */
export const dynamic = "force-dynamic";

export default function SmokeLayout({ children }: { children: ReactNode }) {
  if (process.env.ANNOVIBE_ENABLE_SMOKE !== "1") notFound();
  const repoRoot = process.env.ANNOVIBE_SMOKE_REPO_ROOT ?? process.cwd();
  return <SmokeEnvProvider repoRoot={repoRoot}>{children}</SmokeEnvProvider>;
}
