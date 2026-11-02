import assert from "node:assert/strict";
import test from "node:test";

const {
  isApiRequestAllowed,
  isApiRequestHostAllowed,
  isApiRequestOriginAllowed,
  hasExplicitHostAllowList,
  hasJsonContentType,
} = await import("./request-security.ts");

function request(url, headers = {}) {
  return { url, headers: new Headers(headers) };
}

test("loopback and IP-literal hosts are allowed", () => {
  assert.equal(isApiRequestHostAllowed(request("http://localhost:30141/", { host: "localhost:30141" }), []), true);
  assert.equal(isApiRequestHostAllowed(request("http://127.0.0.1:30141/", { host: "127.0.0.1:30141" }), []), true);
  assert.equal(isApiRequestHostAllowed(request("http://192.168.1.20:30141/", { host: "192.168.1.20:30141" }), []), true);
  assert.equal(isApiRequestHostAllowed(request("http://[::1]:30141/", { host: "[::1]:30141" }), []), true);
});

test("unknown hostnames are rejected unless explicitly configured", () => {
  const req = request("http://evil.example/api/files", { host: "evil.example" });
  assert.equal(isApiRequestHostAllowed(req, []), false);
  assert.equal(isApiRequestHostAllowed(req, ["app.example.com"]), false);
  // A LAN IP in the configured list does not admit an unrelated host either:
  // keeping it out of `hasExplicitHostAllowList()` does not loosen this gate.
  assert.equal(isApiRequestHostAllowed(req, ["192.168.1.10"]), false);
  assert.equal(isApiRequestHostAllowed(req, ["evil.example"]), true);
});

test("same-origin browser requests pass the Origin gate", () => {
  const req = request("http://localhost:30141/api/agent/new", {
    host: "localhost:30141",
    origin: "http://localhost:30141",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(isApiRequestOriginAllowed(req), true);
  assert.equal(isApiRequestAllowed(req, []), true);
});

test("cross-site browser requests are rejected", () => {
  const req = request("http://localhost:30141/api/file-tree/write", {
    host: "localhost:30141",
    origin: "https://evil.example",
    "sec-fetch-site": "same-site",
  });
  assert.equal(isApiRequestOriginAllowed(req), false);
  assert.equal(isApiRequestAllowed(req, []), false);
});

test("Sec-Fetch-Site cross-site is rejected even without an Origin header", () => {
  const req = request("http://localhost:30141/api/file-tree/delete", {
    host: "localhost:30141",
    "sec-fetch-site": "cross-site",
  });
  assert.equal(isApiRequestOriginAllowed(req), false);
});

test("non-browser clients without Origin are preserved", () => {
  const req = request("http://localhost:30141/api/sessions", { host: "localhost:30141" });
  assert.equal(isApiRequestAllowed(req, []), true);
});

test("forwarded host and proto always drive the derived Origin (ADR-0005)", () => {
  // The comparison targets a value the browser also sends, so trusting a header
  // a client could forge buys nothing: that client can just omit Origin and
  // skip the gate. No env flag is involved any more.
  const previous = process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
  const restore = () => {
    if (previous === undefined) delete process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
    else process.env.ANNOVIBE_TRUST_PROXY_HEADERS = previous;
  };
  try {
    delete process.env.ANNOVIBE_TRUST_PROXY_HEADERS;

    // A TLS-terminating proxy is the case this exists for: https Origin, http
    // to Next, Host preserved by the proxy.
    const proxied = request("http://127.0.0.1:30141/api/models", {
      host: "app.example.com",
      "x-forwarded-proto": "https",
      origin: "https://app.example.com",
    });
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    // `proxy_set_header Host localhost` (Host rewritten by the proxy) is
    // recovered from X-Forwarded-Host.
    const rewrittenHost = request("http://127.0.0.1:30141/api/models", {
      host: "localhost:30141",
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
      origin: "https://app.example.com",
    });
    assert.equal(isApiRequestOriginAllowed(rewrittenHost), true);

    // A forged pair still only says what the *request* claims to be: the value
    // is never authoritative, it is the other half of a comparison the same
    // request supplies. A browser cannot set either header cross-site without a
    // CORS preflight this API never answers, and a non-browser client can omit
    // `Origin` / `Sec-Fetch-Site` outright — so this is not an escalation.
    const forgedForwardedHost = request("http://127.0.0.1:30141/api/models", {
      host: "app.example.com",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
      origin: "https://evil.example",
    });
    assert.equal(isApiRequestOriginAllowed(forgedForwardedHost), true);

    const mismatched = request("http://127.0.0.1:30141/api/models", {
      host: "app.example.com",
      "x-forwarded-proto": "https",
      origin: "https://other.example",
    });
    assert.equal(isApiRequestOriginAllowed(mismatched), false);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "1";
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "0";
    // Same answer with the flag off: it no longer influences this gate.
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "1";
    const hostSpoof = request("http://evil.example/api/files", {
      host: "evil.example",
      "x-forwarded-host": "localhost:30141",
    });
    assert.equal(isApiRequestHostAllowed(hostSpoof, []), false);
  } finally {
    restore();
  }
});

test("an explicit allow-list is detected; bind addresses, IP literals and loopback names are not one", () => {
  const keys = ["ANNOVIBE_HOSTNAME", "PI_WEB_HOSTNAME", "ANNOVIBE_ALLOWED_HOSTS", "PI_WEB_ALLOWED_HOSTS"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const clear = () => { for (const key of keys) delete process.env[key]; };
  try {
    clear();
    assert.equal(hasExplicitHostAllowList(), false);

    // `annovibe -H 0.0.0.0` injects the bind address as ANNOVIBE_HOSTNAME: it is
    // a listening socket, not a hostname any browser sends, so it must not count
    // as “the operator configured an allow-list”.
    process.env.ANNOVIBE_HOSTNAME = "0.0.0.0";
    assert.equal(hasExplicitHostAllowList(), false);
    process.env.ANNOVIBE_HOSTNAME = "::";
    assert.equal(hasExplicitHostAllowList(), false);
    process.env.ANNOVIBE_HOSTNAME = "[::]";
    assert.equal(hasExplicitHostAllowList(), false);

    // The gate admits IP literals and loopback names unconditionally, so they
    // express no operator intent either: `annovibe -H 192.168.1.10` behind a
    // proxied custom domain must stay a zero-configuration deployment.
    process.env.ANNOVIBE_HOSTNAME = "192.168.1.10";
    assert.equal(hasExplicitHostAllowList(), false);
    process.env.ANNOVIBE_HOSTNAME = "127.0.0.1";
    assert.equal(hasExplicitHostAllowList(), false);
    process.env.ANNOVIBE_HOSTNAME = "localhost";
    assert.equal(hasExplicitHostAllowList(), false);

    process.env.ANNOVIBE_HOSTNAME = "node01";
    assert.equal(hasExplicitHostAllowList(), true);

    clear();
    process.env.ANNOVIBE_ALLOWED_HOSTS = "app.example.com, ,node01.local";
    assert.equal(hasExplicitHostAllowList(), true);

    clear();
    process.env.ANNOVIBE_ALLOWED_HOSTS = "  ,  ";
    assert.equal(hasExplicitHostAllowList(), false);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test("JSON content-type detection", () => {
  assert.equal(hasJsonContentType(request("http://x/", { "content-type": "application/json; charset=utf-8" })), true);
  assert.equal(hasJsonContentType(request("http://x/", { "content-type": "application/problem+json" })), true);
  assert.equal(hasJsonContentType(request("http://x/", { "content-type": "text/plain" })), false);
});
