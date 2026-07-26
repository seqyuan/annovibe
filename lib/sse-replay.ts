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
  if (!input.afterEventId) return { afterSequence: undefined, replayGap: false };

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
