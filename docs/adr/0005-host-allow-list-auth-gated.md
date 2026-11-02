# 0005 — Host allow-list is gated on authentication; forwarded headers always drive the Origin comparison

## Status

Accepted (2026-06-19). Supersedes the "custom hostnames require `ANNOVIBE_ALLOWED_HOSTS`" wording of
ADR-0001 §2 and narrows the scope of `ANNOVIBE_TRUST_PROXY_HEADERS` as described in ADR-0004's
"Host/Origin validation stays first" bullet (the ordering is unchanged; the *strength* of the Host half is).

## Context

Two independent problems were reported from one real deployment (a custom domain behind a
Cloudflare tunnel, `web-auth.json` with a password, no Annovibe env vars):

1. `https://<domain>/…` returned `403 {"error":"Untrusted request"}`. `proxy.ts` enforced the Host
   allow-list unconditionally, and the list only knows loopback names, IP literals and explicitly
   configured names — so **every** custom domain needed `ANNOVIBE_ALLOWED_HOSTS` before it could even
   reach the login page, and the 403 body named neither the rejected `Host` nor the variable.
2. Even with the domain allow-listed, browser API requests still 403'd: TLS terminated at the tunnel,
   so `Origin: https://…` could never equal the origin derived from `http://` + `Host`. That needed a
   second variable, `ANNOVIBE_TRUST_PROXY_HEADERS=1`.

So a plain "point a domain at it" deployment needed two env vars and a restart, and forgetting either
one produced an indistinguishable "Untrusted request".

The question that forced the decision: *can the Host allow-list simply be removed?* Its purpose is
anti-DNS-rebinding, and the analysis says the **Origin gate cannot replace it**: after a rebound lookup
the attacker's page *is* same-origin with the target, so `Origin` equals the value derived from `Host`
and the comparison passes by construction. Rebinding is therefore stopped only by the Host gate.

But the payoff of rebinding depends entirely on what an unauthenticated caller can reach:

- with a password set, the session cookie is `HttpOnly; SameSite=Lax` **and scoped to the host the
  operator logged in on**, so a rebound page (its own hostname) never receives it;
- what remains reachable is the `public` class only — `/login`, `/api/auth/login`, `/api/auth/status`
  (`lib/api-auth.ts`), i.e. no file read and no agent run;
- the only write path left is a password guess, capped at 10 failures/hour **globally** with a 30 minute
  lockout that lands on the real operator's IP (`lib/auth-rate-limit.ts`).

With **no** password, the gate is the only thing there is — that is the documented LAN workflow, and it
must keep it. That asymmetry is the whole decision.

Separately, `X-Forwarded-Host` / `X-Forwarded-Proto` were gated behind `ANNOVIBE_TRUST_PROXY_HEADERS`
"because forwarded headers are attacker-controlled". For these two headers that reasoning does not hold:
they only feed the *derived origin*, which is compared against the `Origin` / `Sec-Fetch-Site` the same
request carries. A client able to forge them could equally omit both headers and skip the comparison
outright (`isApiRequestOriginAllowed()` allows requests without them, by design, for curl and sidecars),
and a browser cannot set either cross-site without a CORS preflight this API never answers. Trusting them
buys an attacker nothing; refusing them breaks every TLS-terminating proxy by default.

## Decision

1. **The Host allow-list is enforced only when nothing else stops an anonymous caller.**
   `hostAllowListRequired(state, explicitHostAllowList)` in `lib/auth-config.ts` returns `true` for:
   - an unreadable / invalid `web-auth.json` (it could mean "the password is gone" — fail closed),
   - no password (`missing`, or `enabled: false`),
   - an explicit allow-list (`-H host`, `ANNOVIBE_ALLOWED_HOSTS`, `ANNOVIBE_HOSTNAME`).

   Otherwise (password present) an unlisted `Host` is admitted and logged **once per process**
   (`proxy.ts`, capped at 20 distinct hosts). Explicit configuration always wins, so this change can only
   loosen the default, never a deliberate setup.
2. **`X-Forwarded-Host` / `X-Forwarded-Proto` always drive the derived origin.** The flag no longer
   affects `lib/request-security.ts`.
3. **`ANNOVIBE_TRUST_PROXY_HEADERS` now gates `X-Forwarded-For` only** — TOTP trusted IPs
   (`isProxyHeaderTrusted()` in `lib/auth.ts`) and login rate limiting (`trustProxyHeaders()` in
   `lib/auth-rate-limit.ts`) — where a forged value would actually buy something.
4. The Host gate keeps reading **only** the `Host` header (a spoofed `X-Forwarded-Host` must not admit a
   request), and `--hostname 0.0.0.0` / `::` is treated as a bind address rather than a configured
   hostname (`hasExplicitHostAllowList()` in `lib/request-security.ts`), because `bin/pi-web.js` injects
   the bind address into `ANNOVIBE_HOSTNAME`.

`proxy.ts` therefore evaluates the two gates separately; the old combined helper `isApiRequestAllowed()`
stays exported for tests that want "no relaxation", but production code must not call it (it would
re-introduce the unconditional Host gate).

### Amendment (2026-11-02, found in review)

Decision 4's bind-address filter was too narrow. `--hostname` also accepts a concrete LAN address, so
`annovibe -H 192.168.1.10` (password set, custom domain behind a reverse proxy) injected
`ANNOVIBE_HOSTNAME=192.168.1.10`, which counted as "the operator configured a host allow-list" — so the
gate was re-tightened and the domain 403'd again, exactly the failure this ADR exists to remove. `-H
localhost` `/` `-H 127.0.0.1` had the same effect.

The gate admits loopback names and IP literals **unconditionally** (`isApiRequestHostAllowed()`), so
counting any of them as operator intent buys nothing and can only re-tighten the default.
`hasExplicitHostAllowList()` therefore ignores three kinds of value — wildcard bind addresses, IP
literals, and loopback names (`isUnconditionallyAllowedHostname()` in `lib/request-security.ts`). A real
hostname in `ANNOVIBE_HOSTNAME` / `ANNOVIBE_ALLOWED_HOSTS` / `-H` still counts, and the gate itself is
unchanged: an unlisted `Host` is still rejected (`lib/request-security.test.mjs`). The wildcard check
stays separate from `isIP()` because `0.0.0.0` / `::` mean "the operator named no host at all", not "an
address the gate happens to admit".

## Consequences

- A custom domain works with zero configuration as long as a password is set. TLS behind a proxy works
  with zero configuration too; `ANNOVIBE_TRUST_PROXY_HEADERS` is no longer needed for the browser.
- `proxy.ts` reads the auth config before the gate (it needs the state to decide), so a rejected request
  now costs one small file read. Response *ordering* is unchanged: Host/Origin 403 still precedes the
  503 for an invalid config.
- Removal of the unconditional Host gate is a **security-semantics** change: `lib/request-security.test.mjs`
  (forwarded headers, wildcard bind address), `lib/auth-config.test.mjs` (`hostAllowListRequired` matrix)
  and `scripts/api-smoke.mjs` (11a–11c, 12b, 12c, 16b–16d) pin it. `npm test` 628 → 630,
  `npm run test:api` 62 → 68.
- The rejected `Host` is logged once per process — the log line is sanitized and length-capped, so a
  scanner sending random hosts cannot flood it beyond the cap.

## Accepted risks

- **With a password set, any `Host` reaches the `public` class.** A rebound page can render the login
  page, learn whether a password is set (`/api/auth/status`), and attempt password guesses — capped
  globally, and a successful guess would have to come from the victim's own browser session (the
  attacker never holds a cookie for the operator's host). No file access, no agent run. This is the price
  of "custom domains work with no configuration".
- **No-password mode is unchanged and still strict**: unlisted `Host` → 403. Its pre-existing limitation
  also stands — a reverse proxy that rewrites `Host` to `localhost` is admitted as loopback, because the
  gate deliberately reads only `Host`.
- **`X-Forwarded-Proto` / `-Host` are believed without proof.** Judged harmless for the reasons in the
  Context section; the headers never influence *who* the caller is, only which origin the request claims.

## Rejected alternatives

- **`ANNOVIBE_ALLOW_ANY_HOST=1`**: an opt-out switch nobody remembers to set, and a foot-gun in
  password-disabled mode — it would silently remove the only anti-rebinding gate there is.
- **Delete the Host gate outright**: leaves the documented LAN workflow (no password, wildcard bind)
  fully exposed to rebound pages.
- **Trust a host after a first successful login** (persist it to `web-auth.json`): more stateful surface
  (a persisted allow-list that can drift or be tampered with), and the end state for a password-protected
  deployment is the same as this ADR.
- **Keep the flag for the origin comparison and ship an env file instead**: solves only the ergonomics of
  *one* of the two failures, and still requires the operator to discover two variables.
