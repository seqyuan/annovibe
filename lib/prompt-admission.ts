/**
 * The prompt admission window, as a pure decision.
 *
 * `send("prompt")` reserves the run (`activePromptRunId`) and only then awaits
 * `navigateTree()` / `applyModelSelection()`. Those awaits are a window in which
 * the world can change under the reservation: the user presses Stop (`abort`
 * sets `abortedPromptRunId` and calls `inner.abort()`, which is a no-op because
 * no prompt is running yet), or the wrapper is destroyed (idle timer, project
 * trust change, `DELETE`). Without a re-check the reserved run still calls
 * `inner.prompt()` afterwards — a prompt the user cancelled, on a wrapper that
 * may already be gone.
 *
 * The only fence that existed was *after* the fact (`abortedPromptRunId` in the
 * prompt's `.catch`, which suppresses an error event for a run that already
 * ran). This module is the fence *before* `inner.prompt()`.
 *
 * No imports: `npm test` covers every verdict.
 */

export type PromptAdmissionVerdict = "proceed" | "aborted" | "superseded" | "destroyed";

export interface PromptAdmissionSnapshot {
  /** The run reserved at admission. */
  runId: number;
  /** `null` once `finishPromptRun()` released the reservation. */
  activeRunId: number | null;
  /** The run id `abort` marked; `0` when nothing was aborted. */
  abortedRunId: number;
  alive: boolean;
}

/**
 * Order matters: death wins over abort (a destroyed wrapper's listeners are
 * already gone), and abort wins over a released reservation (`finishPromptRun`
 * runs on the abort path too, so `superseded` would otherwise mask the reason).
 */
export function classifyPromptAdmission(snapshot: PromptAdmissionSnapshot): PromptAdmissionVerdict {
  if (!snapshot.alive) return "destroyed";
  if (snapshot.abortedRunId === snapshot.runId) return "aborted";
  if (snapshot.activeRunId !== snapshot.runId) return "superseded";
  return "proceed";
}

/**
 * A cancellation the user asked for (or a wrapper that no longer exists) is not
 * a failure to report: emitting `prompt_error` for it would show an error banner
 * for pressing Stop. `superseded` stays loud — it means the reservation was lost
 * without an abort, which is a bug rather than a decision.
 */
export function isSilentAdmissionCancel(verdict: PromptAdmissionVerdict): boolean {
  return verdict === "aborted" || verdict === "destroyed";
}

const ADMISSION_MESSAGES: Record<Exclude<PromptAdmissionVerdict, "proceed">, string> = {
  aborted: "Prompt cancelled before it started",
  superseded: "Prompt run was superseded before it started",
  destroyed: "Session was closed before the prompt started",
};

export class PromptAdmissionError extends Error {
  readonly code = "PROMPT_ADMISSION_CANCELLED";
  // Explicit field + assignment: Node's `--experimental-strip-types` rejects
  // TypeScript parameter properties.
  readonly verdict: Exclude<PromptAdmissionVerdict, "proceed">;

  constructor(verdict: Exclude<PromptAdmissionVerdict, "proceed">) {
    super(ADMISSION_MESSAGES[verdict]);
    this.verdict = verdict;
    this.name = "PromptAdmissionError";
  }
}

export function isPromptAdmissionError(error: unknown): error is PromptAdmissionError {
  return error instanceof PromptAdmissionError
    || (!!error && typeof error === "object" && (error as { code?: unknown }).code === "PROMPT_ADMISSION_CANCELLED");
}