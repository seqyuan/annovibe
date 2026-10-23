# 0003 — Project SSE events and defer heavy history payloads

## Status

Accepted (2026-10-23)

## Context

pi 0.80's `message_update` carries a cumulative `message` snapshot **and**
`assistantMessageEvent.partial`, which is the same full message again. The
AnnoVibe UI only reads `message`, so forwarding both doubled every streaming
delta and made long replies quadratic; the 200-event replay buffer multiplied
the cost.

Session histories also contain large thinking blocks and inline base64
tool-result images (plots). Loading 50 messages could reach tens of megabytes.

## Decision

- `projectClientEvent()` in `lib/rpc-manager.ts` strips
  `assistantMessageEvent` and `tool_execution_update.args` before sequencing and
  replay.
- `/api/sessions/[id]` and `/context` accept `deferThinking=1` / `deferMedia=1`.
  `lib/context-deferral.ts` blanks thinking text and strips inline image data
  **without changing block indices**. Kernel-plot render results are exempt so
  their save UI keeps the payload.
- `/api/sessions/[id]/media` serves one deferred thinking/image block on demand;
  it reuses cached session entries to avoid reparsing the JSONL.
- Cached contexts record whether they are deferred; a full request rebuilds from
  cached entries instead of reusing a deferred context.

## Consequences

- Upgrading to pi 0.84 (delta-only `message_update`) requires porting a delta
  reducer; the current projection is a 0.80 compatibility measure.
- Any new context-visible block type must keep the same index in deferred and
  full contexts.
