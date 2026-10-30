# 0001 — Filesystem and request boundaries

## Status

Accepted (2026-10-23)

## Context

AnnoVibe exposes file read/write/delete/rename APIs and can run an agent with
the user's full permissions. It also supports binding to a LAN address with
password authentication disabled. A single missing containment check turns the
file browser into a remote arbitrary-filesystem tool, and a missing Host check
allows DNS rebinding.

## Decision

- Every filesystem-facing route that operates on an already-authorized root
  authorizes through `lib/file-access.ts`. Allowed roots are persisted session
  cwds, registered projects, `~/pi-cwd-*`, and roots explicitly added after a
  picker selection. The project picker is the one deliberate exception (see
  [Accepted risks](#accepted-risks)).
- Existing paths are checked with `isExistingPathWithinRoots()`
  (`realpathSync`); paths that may not exist yet use
  `isNewFilePathAllowed()` (lexical target + realpath of the nearest existing
  ancestor). There is exactly one implementation in `lib/path-security.ts`.
- `proxy.ts` validates Host and Origin before authentication via
  `lib/request-security.ts`. Loopback names and IP literals are always allowed;
  custom hostnames require `ANNOVIBE_ALLOWED_HOSTS` or the bound `--hostname`.
- Project-local pi resources are gated by the SDK trust store
  (`lib/project-trust.ts`). Opening a repository does not execute its
  `.pi/extensions` until the user trusts it.

## Consequences

- New routes must not implement route-local `startsWith` checks.
- Newly selected projects/sessions must call `allowFileRoot()`.
- Reverse proxies with an external hostname must configure
  `ANNOVIBE_ALLOWED_HOSTS` (and preserve Host or `X-Forwarded-Host`).

## Accepted risks

- **The project picker bypasses the roots on purpose.** `GET /api/projects/browse`
  lists any readable directory (the only way to reach a brand-new location);
  `POST /api/projects/browse` creates exactly one directory (single segment,
  existing readable parent, non-recursive, empty, `EEXIST` → 409);
  `POST /api/projects {create:true}` creates recursively, then `upsertProject()`
  → `allowFileRoot()` — registering is how a root is added. All three are
  `session`-class (the `classifyApiPath` default) and deliberately skip
  `lib/file-access.ts`: a root allow-list can never admit a new location, and
  that credential can already register any directory as a root and run a
  bash-capable agent.
