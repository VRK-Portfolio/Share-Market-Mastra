import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { POST } from "../src/app/api/upstox/auth/route.ts";
import { GET } from "../src/app/api/upstox/auth/callback/route.ts";
import { createOAuthState, verifyOAuthState } from "../src/lib/upstox/oauth.ts";
import { sessionToken } from "../src/lib/upstox/session.ts";

const values = { UPSTOX_API_KEY: "synthetic-key", UPSTOX_API_SECRET: "synthetic-secret",
  UPSTOX_REDIRECT_URI: "http://localhost:3000/api/upstox/auth/callback", UPSTOX_SESSION_SECRET: randomBytes(32).toString("hex") };
const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
beforeEach(() => Object.assign(process.env, values));
afterEach(() => { for (const [key, value] of Object.entries(previous)) {
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
} });
const callback = (state, cookie, code = "synthetic-code") => new Request(
  `${values.UPSTOX_REDIRECT_URI}?state=${state}&code=${code}`, { headers: { cookie: cookie.split(";")[0] } });
test("OAuth starts only from the same origin and never exposes the app secret", async () => {
  assert.equal((await POST(new Request("http://localhost:3000/api/upstox/auth", { method: "POST" }))).status, 403);
  const response = await POST(new Request("http://localhost:3000/api/upstox/auth",
    { method: "POST", headers: { origin: "http://localhost:3000" } }));
  assert.equal(response.status, 200);
  const body = await response.json();
  const url = new URL(body.url);
  assert.equal(url.origin, "https://api.upstox.com");
  assert.equal(url.searchParams.get("redirect_uri"), values.UPSTOX_REDIRECT_URI);
  assert.equal(url.searchParams.get("client_id"), values.UPSTOX_API_KEY);
  assert.ok(!body.url.includes(values.UPSTOX_API_SECRET));
  assert.ok(response.headers.get("set-cookie").includes("HttpOnly; SameSite=Lax; Max-Age=600"));
});
test("encrypted OAuth state rejects mismatches, expiry, future timestamps and tampering", () => {
  const now = Date.now();
  const { state, cookie } = createOAuthState(now);
  verifyOAuthState(callback(state, cookie), now);
  assert.throws(() => verifyOAuthState(callback("a".repeat(64), cookie), now));
  assert.throws(() => verifyOAuthState(callback(state, cookie), now + 600001));
  assert.throws(() => verifyOAuthState(callback(state, cookie), now - 5001));
  assert.throws(() => verifyOAuthState(callback(state, cookie.replace("upstox-oauth=", "upstox-oauth=bad")), now));
});
test("callback exchanges codes server-side and verifies the active account before setting a session", async t => {
  const { state, cookie } = createOAuthState();
  const upstream = t.mock.method(globalThis, "fetch", async url => String(url).includes("/authorization/token")
    ? Response.json({ access_token: "synthetic-access-token" })
    : Response.json({ status: "success", data: { user_id: "synthetic-user", is_active: true } }));
  const response = await GET(callback(state, cookie));
  assert.equal(response.status, 303);
  assert.equal(new URL(response.headers.get("location")).searchParams.get("upstox"), "connected");
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.some(value => value.includes("Max-Age=0")));
  const session = cookies.find(value => value.startsWith("upstox-session="));
  assert.equal(sessionToken(new Request("http://localhost:3000", { headers: { cookie: session.split(";")[0] } })), "synthetic-access-token");
  assert.ok(!JSON.stringify(cookies).includes("synthetic-access-token"));
  const options = upstream.mock.calls[0].arguments[1];
  assert.equal(options.body.get("grant_type"), "authorization_code");
  assert.equal(options.body.get("client_secret"), values.UPSTOX_API_SECRET);
});
test("invalid state and inactive accounts never create an authenticated session", async t => {
  t.mock.method(console, "error", () => {});
  const upstream = t.mock.method(globalThis, "fetch", async url => String(url).includes("/authorization/token")
    ? Response.json({ access_token: "synthetic-access-token" })
    : Response.json({ status: "success", data: { user_id: "synthetic-user", is_active: false } }));
  const { state, cookie } = createOAuthState();
  const rejected = await GET(callback(state, cookie.replace("upstox-oauth=", "upstox-oauth=bad")));
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal(new URL(rejected.headers.get("location")).searchParams.get("upstox"), "error");
  const inactive = await GET(callback(state, cookie));
  assert.ok(inactive.headers.getSetCookie().every(value => !value.startsWith("upstox-session=")));
});
