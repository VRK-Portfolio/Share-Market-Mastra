import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { POST, DELETE } from "../src/app/api/kite/session/route.ts";
import { GET as callback } from "../src/app/api/kite/session/callback/route.ts";
import { GET as status } from "../src/app/api/kite/session/status/route.ts";
import { terminalAuthStore } from "../src/lib/auth/session.ts";
import { sessionToken } from "../src/lib/broker/session.ts";

const names = ["KITE_API_KEY", "KITE_API_SECRET", "KITE_SESSION_SECRET", "KITE_REDIRECT_URI", "TERMINAL_SESSION_SECRET"];
const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
const terminal = "a".repeat(64);
beforeEach(t => {
  process.env.KITE_API_KEY = "test-key";
  process.env.KITE_API_SECRET = "test-secret-private";
  process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.TERMINAL_SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.KITE_REDIRECT_URI = "https://terminal.test/api/kite/session/callback";
  t.mock.method(terminalAuthStore, "find", async () => ({ expiresAt: new Date(Date.now() + 60_000).toISOString() }));
  t.mock.method(console, "error", () => {});
});
afterEach(() => { for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
const request = (method = "POST", extra = {}) => new Request("https://terminal.test/api/kite/session", {
  method, headers: { cookie: `terminal-session=${terminal}`, origin: "https://terminal.test", ...extra },
});
async function begin() {
  const response = await POST(request());
  assert.equal(response.status, 200);
  const body = await response.json();
  const url = new URL(body.url);
  return { response, url, cookie: response.headers.getSetCookie()[0].split(";")[0], state: new URLSearchParams(url.searchParams.get("redirect_params")).get("state") };
}
test("Connect Kite issues encrypted short-lived Lax state bound to the existing terminal session without calling the broker", async t => {
  const fetcher = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected broker call"); });
  const { response, url, cookie } = await begin();
  assert.equal(url.origin, "https://kite.zerodha.com");
  assert.equal(url.searchParams.get("api_key"), "test-key");
  assert.ok(!url.href.includes(process.env.KITE_API_SECRET));
  assert.ok(!cookie.includes(terminal));
  assert.match(response.headers.get("set-cookie"), /SameSite=Lax.*Max-Age=600/);
  assert.equal(fetcher.mock.callCount(), 0);
});
test("callback exchanges a single-use token with SHA256 checksum and restores the initiating terminal session", async t => {
  const { state, cookie } = await begin();
  const upstream = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.kite.trade/session/token");
    const form = new URLSearchParams(init.body);
    assert.equal(form.get("request_token"), "single-use-token");
    assert.equal(form.get("checksum"), createHash("sha256").update("test-key" + "single-use-token" + "test-secret-private").digest("hex"));
    return Response.json({ status: "success", data: { access_token: "broker-access-private", user_id: "AB1234" } });
  });
  const response = await callback(new Request(`https://terminal.test/api/kite/session/callback?status=success&request_token=single-use-token&state=${state}`, { headers: { cookie } }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://terminal.test/");
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.some(value => value.startsWith(`terminal-session=${terminal};`)));
  assert.ok(cookies.some(value => value.startsWith("kite-oauth=") && value.includes("Max-Age=0")));
  const brokerCookie = cookies.find(value => value.startsWith("kite-session=")).split(";")[0];
  assert.equal(sessionToken(new Request("https://terminal.test", { headers: { cookie: brokerCookie } })), "broker-access-private");
  assert.equal(upstream.mock.callCount(), 1);
  assert.ok(!(await response.text()).includes("broker-access-private"));
});
test("missing, mismatched and expired state, denied login and revoked terminal sessions never exchange tokens", async t => {
  const { state, cookie } = await begin();
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Must not exchange"); });
  for (const [query, headers] of [
    [`status=success&request_token=token&state=${state}`, {}],
    [`status=success&request_token=token&state=${"b".repeat(64)}`, { cookie }],
    [`status=cancelled&state=${state}`, { cookie }],
  ]) {
    const response = await callback(new Request(`https://terminal.test/api/kite/session/callback?${query}`, { headers }));
    assert.match(response.headers.get("location"), /kite_error=connection-failed/);
    assert.ok(!response.headers.getSetCookie().some(value => value.startsWith("kite-session=")));
  }
  t.mock.method(Date, "now", () => Date.parse("2099-01-01T00:00:00Z"));
  assert.match((await callback(new Request(`https://terminal.test/api/kite/session/callback?status=success&request_token=token&state=${state}`, { headers: { cookie } }))).headers.get("location"), /kite_error/);
  assert.equal(upstream.mock.callCount(), 0);
});
test("configuration and origin errors are explicit, status does not generate tokens, disconnect clears the session", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  assert.equal((await POST(request("POST", { origin: "https://other.test" }))).status, 403);
  delete process.env.KITE_API_SECRET;
  assert.equal((await POST(request())).status, 503);
  assert.equal((await status(request("GET"))).status, 200);
  assert.equal((await DELETE(request())).status, 200);
  assert.equal(upstream.mock.callCount(), 0);
});
test("revoked initiating terminal session prevents OAuth callback even if state and broker token look valid", async t => {
  const { state, cookie } = await begin();
  t.mock.method(terminalAuthStore, "find", async () => null);
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Must not exchange"); });
  const response = await callback(new Request(`https://terminal.test/api/kite/session/callback?status=success&request_token=token&state=${state}`, { headers: { cookie } }));
  assert.match(response.headers.get("location"), /kite_error=connection-failed/);
  assert.equal(upstream.mock.callCount(), 0);
});
