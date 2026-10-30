export function nextRunStartedAt(
  current: number | null,
  event: { type: string; willRetry?: unknown },
  now: number,
): number | null {
  if (event.type === "prompt_admitted" || event.type === "agent_start") {
    return current ?? now;
  }
  if (
    event.type === "agent_settled"
    || (event.type === "agent_end" && event.willRetry !== true)
  ) {
    return null;
  }
  return current;
}
