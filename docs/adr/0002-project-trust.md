# 0002 — Project trust gates project-local pi resources

## Status

Accepted (2026-10-23)

## Context

`SettingsManager` defaults to `projectTrusted = true`. `createAgentSessionServices()`
therefore imports `.pi/extensions` from the session cwd and runs their
`session_start` handlers. Opening a malicious repository in the web UI was
enough to execute repository-controlled code.

## Decision

- `startRpcSession()` passes `resourceLoaderReloadOptions` from
  `projectTrustReloadOptions()` whenever the project contains trust-requiring
  resources.
- The decision is stored in pi's `ProjectTrustStore` (shared with the CLI), not
  in an AnnoVibe-only file.
- `/api/project-trust` exposes status and updates; `ProjectTrustBanner` shows the
  prompt in the composer. Trusting destroys **idle** wrappers for that cwd so
  the next start reloads project resources; busy wrappers pick it up on their
  next start.
- Binding extensions happens before the custom system prompt is built, because
  `session_start` / `resources_discover` can change prompts, skills, statuses,
  and widgets.

## Consequences

- A project with project-local extensions/skills opens without them until
  trusted; the banner explains why.
- Do not move `bindExtensions()` after the prompt construction without
  re-applying the custom prompt.
