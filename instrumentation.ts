/**
 * Every server instance boots this once, before it accepts a request — which is
 * why it does one thing only: start the automation runner's timer. The first
 * tick is deliberately not awaited (`register()` delaying readiness would trade a
 * 15 s sleep for a slower app).
 *
 * Contract: `docs/plans/2026-11-10-automation-design-v2.md` §5.1 (E6 — there was
 * no `instrumentation.ts` before this file, so a host that never opens the UI
 * would never run a task).
 *
 * Three guards, each for a measured reason:
 *
 * 1. `NEXT_RUNTIME !== "nodejs"` — the edge runtime has no `fs`, no child
 *    processes and no session store. `register()` is called in every runtime.
 * 2. `NEXT_PHASE === "phase-production-build"` — belt and braces. C0 measured
 *    that `next build` does **not** call `register()`, but route modules *are*
 *    evaluated during the build, and the runner's import path is shared with
 *    them; this line keeps that door shut if the behaviour ever changes.
 * 3. The import is **dynamic and inside the function body** — a top-level
 *    `import` would pull the runner (and `lib/rpc-manager.ts`, and the SDK)
 *    into the build-time/edge module graph, where guard 2 cannot help: the
 *    module would already be evaluated before this file runs.
 *    `lib/automation-boot.test.mjs` pins all three.
 *
 * `startAutomationRunner()` is idempotent (`globalThis.__piAutomationRunner`), so
 * the route-level lazy start (guide: `GET /api/workbench/status` /
 * `GET /api/automations` in C4) can call it too without a second timer.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { startAutomationRunner } = await import("./lib/automation-runner");
  startAutomationRunner();
}
