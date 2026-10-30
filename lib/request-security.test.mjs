import assert from "node:assert/strict";
import test from "node:test";

const {
  isApiRequestAllowed,
  isApiRequestHostAllowed,
  isApiRequestOriginAllowed,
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

test("forwarded host and proto affect Origin only when the proxy flag is set", () => {
  const previous = process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
  const restore = () => {
    if (previous === undefined) delete process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
    else process.env.ANNOVIBE_TRUST_PROXY_HEADERS = previous;
  };
  try {
    delete process.env.ANNOVIBE_TRUST_PROXY_HEADERS;
    const spoofed = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
      origin: "https://evil.example",
    });
    assert.equal(isApiRequestOriginAllowed(spoofed), false);

    const matchesHost = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
      origin: "http://127.0.0.1:30141",
    });
    assert.equal(isApiRequestOriginAllowed(matchesHost), true);

    const protoOnly = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-proto": "https",
      origin: "https://127.0.0.1:30141",
    });
    assert.equal(isApiRequestOriginAllowed(protoOnly), false);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "1";
    const proxied = request("http://127.0.0.1:30141/api/models", {
      host: "127.0.0.1:30141",
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
      origin: "https://app.example.com",
    });
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "true";
    assert.equal(isApiRequestOriginAllowed(proxied), true);

    process.env.ANNOVIBE_TRUST_PROXY_HEADERS = "0";
    assert.equal(isApiRequestOriginAllowed(spoofed), false);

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

test("JSON content-type detection", () => {
  assert.equal(hasJsonContentType(request("http://x/", { "content-type": "application/json; charset=utf-8" })), true);
  assert.equal(hasJsonContentType(request("http://x/", { "content-type": "application/problem+json" })), true);
  assert.equal(hasJsonContentType(request("http://x/", { "content-type": "text/plain" })), false);
});
