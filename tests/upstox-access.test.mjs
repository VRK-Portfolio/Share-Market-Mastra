import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server.js";
import { proxy } from "../src/proxy.ts";
import { sessionCookie, isSameOrigin } from "../src/lib/upstox/session.ts";

const previous = process.env.UPSTOX_SESSION_SECRET;
let token;
beforeEach(() => {
  process.env.UPSTOX_SESSION_SECRET = randomBytes(32).toString("hex");
  token = randomUUID();
});
afterEach(() => {
  if (previous === undefined) delete process.env.UPSTOX_SESSION_SECRET;
  else process.env.UPSTOX_SESSION_SECRET = previous;
});
const request = (path, cookie = "", method = "GET") => new NextRequest(`https://terminal.example${path}`, {
  method, headers: cookie ? { cookie: cookie.split(";")[0] } : {},
});
const activeProfile = () => Response.json({ status: "success", data: { user_id: "synthetic-user", is_active: true } });

test("anonymous pages require only Upstox login and protected APIs remain inaccessible", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  for (const path of ["/", "/fno", "/risk", "/screener"]) {
    const response = await proxy(request(path));
    assert.equal(response.headers.get("location"), "https://terminal.example/login");
    assert.equal(response.status, 307);
  }
  for (const path of ["/api/upstox/analysis", "/api/upstox/paper", "/api/upstox/orders", "/api/upstox/sentiment"]) {
    const response = await proxy(request(path));
    assert.equal(response.status, 401);
    assert.equal((await response.json()).upstoxAuthRequired, true);
  }
  assert.equal(upstream.mock.callCount(), 0);
});
test("login, OAuth start/callback and session management do not require a terminal login", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  for (const [path, method] of [
    ["/login", "GET"], ["/api/upstox/auth", "POST"], ["/api/upstox/auth/callback", "GET"],
    ["/api/upstox/session/status", "GET"], ["/api/upstox/session", "POST"], ["/api/upstox/session", "DELETE"],
  ]) assert.equal((await proxy(request(path, "", method))).headers.get("x-middleware-next"), "1");
  assert.equal(upstream.mock.callCount(), 0);
});
test("a verified saved Upstox session opens every workspace and skips login on reload", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => activeProfile());
  const cookie = sessionCookie(token);
  for (const path of ["/", "/fno", "/risk", "/screener", "/api/upstox/analysis", "/"]) {
    const response = await proxy(request(path, cookie));
    assert.equal(response.headers.get("x-middleware-next"), "1");
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
  const login = await proxy(request("/login", cookie));
  assert.equal(login.headers.get("location"), "https://terminal.example/");
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(upstream.mock.calls[0].arguments[1].headers.Authorization, `Bearer ${token}`);
});
test("terminal cookies and tampered Upstox cookies cannot unlock the dashboard", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  for (const cookie of ["terminal-session=old-administrator-session", "upstox-session=forged"]) {
    const response = await proxy(request("/", cookie));
    assert.equal(response.status, 307);
    assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  }
  assert.equal(upstream.mock.callCount(), 0);
});
test("expiry and revocation clear the broker session and permit login without a redirect loop", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const upstream = t.mock.method(globalThis, "fetch", async () => activeProfile());
  const cookie = sessionCookie(token);
  assert.equal((await proxy(request("/", cookie))).headers.get("x-middleware-next"), "1");
  now += 30_001;
  upstream.mock.mockImplementation(async () => Response.json({ status: "error" }, { status: 401 }));
  const expired = await proxy(request("/", cookie));
  assert.equal(expired.headers.get("location"), "https://terminal.example/login");
  assert.match(expired.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await proxy(request("/login", cookie))).headers.get("x-middleware-next"), "1");
});
test("inactive accounts and broker outages fail closed instead of unlocking the app", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "success", data: { user_id: "synthetic-user", is_active: false },
  }));
  assert.equal((await proxy(request("/", sessionCookie(token)))).status, 307);
  upstream.mock.mockImplementation(async () => Response.json({}, { status: 503 }));
  const outage = await proxy(request("/", sessionCookie(token)));
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get("x-middleware-next"), null);
});
test("missing encryption configuration never bypasses broker authentication", async t => {
  t.mock.method(console, "error", () => {});
  const cookie = sessionCookie(token);
  delete process.env.UPSTOX_SESSION_SECRET;
  assert.equal((await proxy(request("/", cookie))).status, 503);
});
test("same-origin checks use actual Host, not arbitrary forwarding headers", () => {
  const internal = (origin, extra = {}) => new Request("http://localhost:3107/api/upstox/auth", {
    headers: { origin, host: "127.0.0.1:3107", ...extra },
  });
  assert.equal(isSameOrigin(internal("http://127.0.0.1:3107")), true);
  assert.equal(isSameOrigin(internal("http://localhost:3107")), false);
  assert.equal(isSameOrigin(internal("http://attacker.example", { "x-forwarded-host": "attacker.example" })), false);
});
