import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { DELETE, GET, POST } from "../src/app/api/groww/session/route.ts";
import { GET as status } from "../src/app/api/groww/session/status/route.ts";
import { sessionCookie, sessionToken } from "../src/lib/groww/session.ts";

const originalSecret = process.env.GROWW_SESSION_SECRET;
const originalApiKey = process.env.GROWW_API_KEY;
const originalApiSecret = process.env.GROWW_API_SECRET;
const token = "test-access-token";
beforeEach(() => {
  process.env.GROWW_SESSION_SECRET = randomBytes(32).toString("hex");
  delete process.env.GROWW_API_KEY;
  delete process.env.GROWW_API_SECRET;
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.GROWW_SESSION_SECRET;
  else process.env.GROWW_SESSION_SECRET = originalSecret;
  if (originalApiKey === undefined) delete process.env.GROWW_API_KEY;
  else process.env.GROWW_API_KEY = originalApiKey;
  if (originalApiSecret === undefined) delete process.env.GROWW_API_SECRET;
  else process.env.GROWW_API_SECRET = originalApiSecret;
});

function connect(body = { accessToken: token }, origin = "http://localhost") {
  return new Request("http://localhost/api/groww/session", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}

function withCookie(cookie, url = "http://localhost/api/groww/session/status") {
  return new Request(url, { headers: { Cookie: cookie.split(";")[0] } });
}

test("verifies token with Groww before setting an encrypted browser-session cookie", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ status: "SUCCESS", payload: {} }));
  const response = await POST(connect());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { connected: true });
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie.includes("HttpOnly"));
  assert.ok(cookie.includes("SameSite=Strict"));
  assert.ok(!cookie.includes("Max-Age"));
  assert.ok(!cookie.includes("Expires"));
  assert.ok(!cookie.includes(token));
  assert.equal(response.headers.get("cache-control"), "no-store");
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, "https://api.groww.in/v1/user/detail");
  assert.equal(options.headers.Authorization, `Bearer ${token}`);
  assert.equal(options.headers["X-API-VERSION"], "1.0");
  const check = await status(withCookie(cookie));
  assert.deepEqual(await check.json(), { connected: true });
});

test("order details can use the saved session without a UI authorization header", async (t) => {
  const cookie = sessionCookie(token);
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ status: "SUCCESS" }));
  const response = await GET(withCookie(cookie, "http://localhost/api/groww/session?groww_order_id=ORDER123&segment=CASH"));
  assert.equal(response.status, 200);
  assert.equal(upstream.mock.calls[0].arguments[1].headers.Authorization, `Bearer ${token}`);
});

test("missing and tampered cookies are disconnected and cannot fetch orders", async () => {
  const cookie = sessionCookie(token);
  const [name, value] = cookie.split(";")[0].split("=");
  const tampered = `${name}=${value[0] === "A" ? "B" : "A"}${value.slice(1)}`;
  for (const invalid of ["unrelated=123", `${name}=invalid`, tampered]) {
    const response = await status(withCookie(invalid));
    assert.deepEqual(await response.json(), { connected: false });
    assert.ok(response.headers.get("set-cookie").includes("Max-Age=0"));
    const order = await GET(withCookie(invalid, "http://localhost/api/groww/session?groww_order_id=ORDER123&segment=CASH"));
    assert.equal(order.status, 401);
  }
});

test("disconnect clears the browser cookie", async () => {
  const response = await DELETE(new Request("http://localhost/api/groww/session", { method: "DELETE", headers: { Origin: "http://localhost" } }));
  assert.deepEqual(await response.json(), { connected: false });
  assert.ok(response.headers.get("set-cookie").includes("Max-Age=0"));
});

test("invalid inputs and cross-origin mutations never call Groww", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected upstream request"); });
  for (const body of [null, {}, { accessToken: "" }, { accessToken: 123 }, { accessToken: "Bearer token" }, { accessToken: "a".repeat(3001) }]) {
    assert.equal((await POST(connect(body))).status, 400);
  }
  assert.equal((await POST(connect(undefined, "https://other.example"))).status, 403);
  assert.equal((await DELETE(new Request("http://localhost/api/groww/session", { method: "DELETE", headers: { Origin: "https://other.example" } }))).status, 403);
  const malformed = new Request("http://localhost/api/groww/session", { method: "POST", body: "{" });
  assert.equal((await POST(malformed)).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
});

test("rejected tokens and unsuccessful Groww responses never create sessions", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch");
  for (const code of [401, 403, 429, 500]) {
    upstream.mock.mockImplementation(async () => Response.json({ status: "FAILURE" }, { status: code }));
    const response = await POST(connect());
    assert.equal(response.status, code === 401 || code === 403 ? code : 502);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok((await response.json()).error);
  }
  upstream.mock.mockImplementation(async () => Response.json({ status: "FAILURE" }));
  assert.equal((await POST(connect())).status, 502);
});

test("network and invalid JSON failures are explicit and do not log the token", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const upstream = t.mock.method(globalThis, "fetch");
  for (const implementation of [
    async () => { throw new Error(token); },
    async () => new Response("Not JSON"),
  ]) {
    upstream.mock.mockImplementation(implementation);
    const response = await POST(connect());
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok((await response.json()).error);
  }
  assert.ok(!JSON.stringify(log.mock.calls).includes(token));
});

test("missing secret fails explicitly instead of creating an insecure session", async (t) => {
  t.mock.method(console, "error", () => {});
  delete process.env.GROWW_SESSION_SECRET;
  const response = await POST(connect());
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.match((await response.json()).error, /GROWW_SESSION_SECRET/);
});

test("Groww unauthorized response clears a saved session", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "FAILURE" }, { status: 401 }));
  const response = await GET(withCookie(sessionCookie(token), "http://localhost/api/groww/session?groww_order_id=ORDER123&segment=CASH"));
  assert.equal(response.status, 401);
  assert.ok(response.headers.get("set-cookie").includes("Max-Age=0"));
});

function configureApiKey() {
  process.env.GROWW_API_KEY = "test-server-api-key";
  process.env.GROWW_API_SECRET = "test-server-api-secret";
}

test("API-key connection signs Groww's approval request server-side and verifies the generated token before setting a cookie", async t => {
  configureApiKey();
  const now = Date.parse("2026-11-30T10:00:00+05:30");
  t.mock.method(Date, "now", () => now);
  const upstream = t.mock.method(globalThis, "fetch", async url => {
    if (url === "https://api.groww.in/v1/token/api/access") {
      return Response.json({ token, isActive: true, expiry: "2026-12-01T06:00:00" });
    }
    assert.equal(url, "https://api.groww.in/v1/user/detail");
    return Response.json({ status: "SUCCESS", payload: {} });
  });
  const response = await POST(connect({ method: "API_KEY" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { connected: true });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(upstream.mock.callCount(), 2);
  const [, options] = upstream.mock.calls[0].arguments;
  const timestamp = Math.floor(now / 1000).toString();
  assert.deepEqual(JSON.parse(options.body), {
    key_type: "approval", timestamp,
    checksum: createHash("sha256").update(process.env.GROWW_API_SECRET + timestamp).digest("hex"),
  });
  assert.equal(options.method, "POST");
  assert.equal(options.cache, "no-store");
  assert.deepEqual(options.headers, { Accept: "application/json", "Content-Type": "application/json",
    Authorization: "Bearer test-server-api-key", "X-API-VERSION": "1.0" });
  assert.ok(options.signal instanceof AbortSignal);
  assert.ok(!options.body.includes(process.env.GROWW_API_SECRET));
  assert.equal(upstream.mock.calls[1].arguments[1].headers.Authorization, `Bearer ${token}`);
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie.includes("HttpOnly") && cookie.includes("SameSite=Strict"));
  assert.ok(!cookie.includes(token) && !cookie.includes(process.env.GROWW_API_KEY));
  assert.equal(sessionToken(withCookie(cookie)), token);
});

test("missing server credentials or session encryption configuration never consumes a token request", async t => {
  t.mock.method(console, "error", () => {});
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  for (const [key, secret] of [[undefined, undefined], ["test-server-api-key", undefined], [undefined, "test-server-api-secret"]]) {
    if (key) process.env.GROWW_API_KEY = key; else delete process.env.GROWW_API_KEY;
    if (secret) process.env.GROWW_API_SECRET = secret; else delete process.env.GROWW_API_SECRET;
    const response = await POST(connect({ method: "API_KEY" }));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match((await response.json()).error, /GROWW_API_KEY and GROWW_API_SECRET/);
  }
  configureApiKey();
  delete process.env.GROWW_SESSION_SECRET;
  const response = await POST(connect({ method: "API_KEY" }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /GROWW_SESSION_SECRET/);
  assert.equal(upstream.mock.callCount(), 0);
});

test("API-key connection rejects browser-supplied secrets and cross-origin requests", async t => {
  configureApiKey();
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  for (const body of [
    { method: "API_KEY", apiKey: "browser-key", apiSecret: "browser-secret" },
    { method: "API_KEY", accessToken: token }, { method: "TOTP" },
  ]) {
    assert.equal((await POST(connect(body))).status, 400);
  }
  assert.equal((await POST(connect({ method: "API_KEY" }, "https://other.example"))).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
});

test("approval denial, token rate limits and provider failures stay explicit without retries or credential leakage", async t => {
  configureApiKey();
  const log = t.mock.method(console, "error", () => {});
  const upstream = t.mock.method(globalThis, "fetch");
  for (const status of [401, 403, 429, 500]) {
    upstream.mock.mockImplementation(async () => Response.json({
      error: { message: `${process.env.GROWW_API_KEY} ${process.env.GROWW_API_SECRET} ${token}` },
    }, { status }));
    const previousCalls = upstream.mock.callCount();
    const response = await POST(connect({ method: "API_KEY" }));
    assert.equal(response.status, status === 500 ? 502 : status === 401 ? 403 : status);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.match(body, status === 429 ? /limit/ : /approval|approve/i);
    for (const secret of [process.env.GROWW_API_KEY, process.env.GROWW_API_SECRET, token]) assert.ok(!body.includes(secret));
    assert.equal(upstream.mock.callCount(), previousCalls + 1);
  }
  assert.ok(!JSON.stringify(log.mock.calls).includes(process.env.GROWW_API_SECRET));
});

test("inactive tokens, malformed token responses and failed generated-token verification never create sessions", async t => {
  configureApiKey();
  t.mock.method(console, "error", () => {});
  const upstream = t.mock.method(globalThis, "fetch");
  for (const [body, code] of [
    [{ token, isActive: false }, 403], [{ token: "Bearer invalid", isActive: true }, 502],
    [{ status: "FAILURE", error: { message: process.env.GROWW_API_SECRET } }, 502],
    [{ token: 123 }, 502],
  ]) {
    upstream.mock.mockImplementation(async () => Response.json(body));
    const response = await POST(connect({ method: "API_KEY" }));
    assert.equal(response.status, code);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok(!(await response.text()).includes(process.env.GROWW_API_SECRET));
  }
  for (const implementation of [
    async () => { throw new Error(`${process.env.GROWW_API_KEY} ${process.env.GROWW_API_SECRET}`); },
    async () => new Response("Not JSON"),
    async url => url.endsWith("/token/api/access") ? Response.json({ token, isActive: true })
      : Response.json({ status: "FAILURE" }, { status: 401 }),
  ]) {
    upstream.mock.mockImplementation(implementation);
    const response = await POST(connect({ method: "API_KEY" }));
    assert.ok([401, 502].includes(response.status));
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok(!(await response.text()).includes(process.env.GROWW_API_SECRET));
  }
});
