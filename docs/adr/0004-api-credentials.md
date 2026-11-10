# 0004 — API credentials for browsers and sidecars

## Status

Accepted (2026-10-25)

## Context

AnnoVibe runs a local "sidecar" architecture: the Next.js server spawns an IM
gateway child process, and the `annovibe` supervisor calls an internal runtime
endpoint. Those callers have no browser session cookie.

The original implementation granted them access by inspecting the request:
`proxy.ts` and `lib/im/gateway-auth.ts` treated a request as "local" when
`Host`/`nextUrl.hostname` was `localhost`/`127.0.0.1`, or when
`X-Forwarded-For` started with `127.0.0.1`. All of those are client-controlled.

Consequence (reproduced 2026-10-25 against a LAN-bound instance with a password
set): a remote client sent `Host: localhost` and

1. read the gateway bearer token from `GET /api/im/gateway-token`,
2. rewrote project IM config / bot secrets via `PATCH /api/im/project`,
3. entered the pairing code and got itself added to `allowedUsers` through
   `POST /api/im/turn`, after which the agent ran with full tool permissions.

## Decision

Trust is derived from **credentials only**, never from request metadata.
`lib/api-auth.ts` owns the single classification table:

| class | path | credential |
|---|---|---|
| `public` | `/login`, `/icon.svg`, `/favicon.ico`, `/api/auth/login`, `/api/auth/status` | none |
| `internal` | `/api/internal/*` | `x-annovibe-internal-token` = `ANNOVIBE_INTERNAL_TOKEN`, else session cookie |
| `gateway` | `/api/im/turn`, `/api/im/cancel`, `/api/im/projects` (exact) | `Authorization: Bearer` — the route calls `verifyGatewayToken()`, else session cookie |
| `memory` | `/api/memory/*` | internal token, else session cookie |
| `session` | everything else (fail-closed, incl. unknown paths) | session cookie |

Supporting rules:

- Host/Origin validation stays first: it is also the CSRF gate for the bearer
  and internal channels.
- The gateway token is a shared secret in `~/.pi/agent/im/gateway.json`
  (0600). Both sides read it per request, so there is no HTTP bootstrap
  endpoint (`/api/im/gateway-token` is deleted) and a rotation takes effect
  without a restart.
- The gateway must resolve the agent directory exactly like the server
  (`PI_CODING_AGENT_DIR`), otherwise the two processes read different token
  files and every request fails closed.
- Only one gateway may run per agent directory (`im/gateway.lock`, O_EXCL +
  liveness/cmdline check). Shutdown keeps the token and records
  `pid: 0` / `stoppedAt`; clearing the secret on exit used to take IM down
  until someone reopened the settings panel.
- File writes outside `lib/file-access.ts` need a membership allow-list;
  `PATCH /api/skills` validates the path against the skills the loader returned
  for the same cwd (`lib/skills-path-guard.ts`).

## Consequences

- New routes must be classified in `lib/api-auth.ts`; a new sidecar path is a
  deliberate act, not a side effect of a prefix.
- A route in the `gateway` class MUST call `verifyGatewayToken()` itself — the
  proxy only checks that a Bearer credential is present.
- `/api/memory/*` is reachable by an external sidecar only when
  `ANNOVIBE_INTERNAL_TOKEN` is configured (the `annovibe` supervisor sets it).
- Tests in `lib/api-auth.test.mjs` lock the table, including
  `/api/im/gateway-token` mapping to `session`.

## Accepted risks

- `PATCH /api/im/project` accepts any **existing directory** as a project
  (it rejects missing/non-directory paths, 0.9). That is the normal "pick a
  directory, enable IM" registration path and is cookie-only; it is not
  restricted to `lib/file-access.ts` roots because registering the directory is
  exactly how a new root is added.
- No-password mode (`auth.enabled === false`) remains open to the LAN by
  design; Host/Origin checks still apply.
- **CSP is deliberately CSP-lite.** `next.config.mjs` sets only
  `base-uri`/`object-src`/`frame-ancestors`/`form-action`. Widgets are
  `srcdoc` iframes that inherit the parent document's CSP, their own meta CSP
  needs inline scripts plus four CDNs, and Next injects an inline
  `beforeInteractive` theme bootstrap. A nonce/`strict-dynamic` `script-src`
  would break every widget and the theme. The smoke asserts that a widget still
  renders with the headers in place (0.9).
- **Provider base URLs stay unrestricted by network range.** They are
  user-supplied and user-initiated (`/api/models-config/discover`,
  `/api/models-config/test`, and chat inference all reach them), so loopback /
  RFC1918 / CGNAT targets remain allowed for a local Ollama, LM Studio, vLLM or
  a Tailscale peer. The accepted mitigation level is (a) http/https only,
  (b) a link-local/metadata address block for literals, and (c)
  `redirect: "manual"` with a single same-host (or http→https) follow, all
  applied in `lib/model-discovery.ts`. The provider *test* and chat-inference
  paths call the configured endpoint through the SDK and are outside this
  scope. Connect-time IP pinning is explicitly rejected: Next's patched global
  `fetch` does not reliably expose an undici dispatcher/`lookup` hook.
