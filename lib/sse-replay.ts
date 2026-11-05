export interface ReplayEventCursor {
  [key: string]: unknown;
  __eventSequence?: unknown;
}

export interface ReplayPlan {
  afterSequence: number | undefined;
  replayGap: boolean;
}

export function planEventReplay(input: {
  streamEpoch: string;
  nextSequence: number;
  events: ReplayEventCursor[];
  afterEventId?: string;
}): ReplayPlan {
  if (!input.afterEventId) {
    // No cursor: the client is mounting mid-run (page refresh, tab return, or an
    // error-boundary retry). The wire format is delta-only, so replaying a ring
    // buffer that has already been trimmed from the head is NOT a faithful stream
    // — the first delta can arrive for a `contentIndex` the client never saw a
    // start for. Report the gap so the client reloads the dense file baseline
    // instead of trusting a headless tail (`replay_gap` → `reload`).
    const oldestSequence = input.events.length > 0
      ? Number(input.events[0].__eventSequence)
      : undefined;
    const trimmed = Number.isSafeInteger(oldestSequence) && (oldestSequence as number) > 1;
    return { afterSequence: undefined, replayGap: trimmed };
  }

  const separator = input.afterEventId.lastIndexOf(":");
  const requestedEpoch = separator > 0 ? input.afterEventId.slice(0, separator) : "";
  const requestedSequence = separator > 0 ? Number(input.afterEventId.slice(separator + 1)) : NaN;
  if (requestedEpoch !== input.streamEpoch || !Number.isSafeInteger(requestedSequence)) {
    return { afterSequence: undefined, replayGap: true };
  }

  const oldestSequence = input.events.length > 0
    ? Number(input.events[0].__eventSequence)
    : input.nextSequence;
  if (!Number.isSafeInteger(oldestSequence) || requestedSequence < oldestSequence - 1) {
    return { afterSequence: undefined, replayGap: true };
  }

  return { afterSequence: requestedSequence, replayGap: false };
}
