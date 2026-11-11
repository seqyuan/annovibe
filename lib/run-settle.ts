/**
 * Which event settles *which* prompt run — the pure half of
 * `AgentSessionWrapper.waitForRunSettled()`.
 *
 * Zero imports on purpose: `lib/rpc-manager.ts` pulls in the SDK and a pile of
 * extensionless `./x` value imports that `npm test`'s
 * `--experimental-strip-types` loader cannot resolve, so anything imported *by*
 * rpc-manager and unit-tested has to be standalone. The wrapper keeps only the
 * subscription + timeout; the decision lives here.
 *
 * Measured (C0-2) on a real run:
 *
 * - `prompt_done` / `prompt_error` **always** carry `__runId`.
 * - `agent_settled` carries `__runId` only when it arrives *before*
 *   `finishPromptRun()` (that is when `forwardEvent()` injects it). The one that
 *   arrives afterwards has `__runId === undefined` — so an "agent_settled with
 *   no runId" must be ignored, or a later, unrelated settle would be read as
 *   the end of *this* run.
 * - after `abort` **no event at all** is emitted (only `prompt_admitted` came
 *   first). That is why the timeout is settled by the wrapper itself instead of
 *   waiting for an echo.
 */

export type RunSettleOutcome = "settled" | "error";

/**
 * Classify one event for one run id.
 *
 * Returns `null` for everything that does not settle `runId` — including
 * `agent_settled` without a run id and any event belonging to another run.
 */
export function classifySettleEvent(event: unknown, runId: number): RunSettleOutcome | null {
  if (!event || typeof event !== "object") return null;
  const { type, __runId } = event as { type?: unknown; __runId?: unknown };
  // Strict comparison: `undefined !== runId`, which is exactly how an
  // un-injected (late) `agent_settled` is rejected.
  if (__runId !== runId) return null;
  if (type === "prompt_done") return "settled";
  if (type === "prompt_error") return "error";
  if (type === "agent_settled") return "settled";
  return null;
}
