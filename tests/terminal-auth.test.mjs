import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { BSON, Collection, MongoClient, MongoServerError, ObjectId } from "mongodb";
import { NextRequest } from "next/server.js";
import { POST as login } from "../src/app/api/auth/login/route.ts";
import { POST as logout } from "../src/app/api/auth/logout/route.ts";
import { GET as status } from "../src/app/api/auth/session/route.ts";
import { hashTerminalPassword, verifyTerminalPassword } from "../src/lib/auth/password.ts";
import { terminalAuthStore, terminalCookieName, terminalSession } from "../src/lib/auth/session.ts";
import { closePaperDatabase } from "../src/lib/paper/database.ts";
import { proxy } from "../src/proxy.ts";
import { isSameOrigin, sessionToken } from "../src/lib/broker/session.ts";
import { terminalUsers } from "../src/lib/auth/users.ts";
import { POST as beginKite } from "../src/app/api/kite/session/route.ts";
import { GET as kiteCallback } from "../src/app/api/kite/session/callback/route.ts";

const names = ["TERMINAL_ADMIN_USERNAME", "TERMINAL_ADMIN_PASSWORD_HASH", "TERMINAL_SESSION_SECRET", "MONGODB_URI", "MONGODB_DB", "NODE_ENV",
  "TERMINAL_LOGIN_MODE", "TERMINAL_KITE_USER_ID", "TERMINAL_KITE_USER_EMAIL", "KITE_API_KEY", "KITE_API_SECRET", "KITE_SESSION_SECRET", "KITE_REDIRECT_URI"];
const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
const email = "private-test-admin@example.com";
const userId = new ObjectId();
const password = "strong-test-password";
const clone = (record) => BSON.deserialize(BSON.serialize(record));
let records;
let now;
beforeEach(async (t) => {
  records = new Map();
  now = Date.parse("2026-11-17T12:00:00+05:30");
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  delete process.env.TERMINAL_ADMIN_USERNAME;
  delete process.env.TERMINAL_ADMIN_PASSWORD_HASH;
  delete process.env.TERMINAL_LOGIN_MODE;
  delete process.env.TERMINAL_KITE_USER_ID;
  delete process.env.TERMINAL_KITE_USER_EMAIL;
  records.set(`users:${userId}`, { _id: userId, email, name: "Test trader", passwordHash: await hashTerminalPassword(password) });
  process.env.TERMINAL_SESSION_SECRET = randomBytes(48).toString("hex");
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017";
  process.env.MONGODB_DB = "terminal_auth_tests";
  process.env.NODE_ENV = "production";
  t.mock.method(MongoClient.prototype, "connect", async function () { return this; });
  t.mock.method(Collection.prototype, "createIndex", async () => "expiresAt_1");
  t.mock.method(Collection.prototype, "updateOne", async function (filter, update, options = {}) {
    const key = `${this.collectionName}:${filter._id}`;
    const current = records.get(key);
    if (this.collectionName === "users") {
      if (!current || current.passwordHash !== filter.passwordHash) return { matchedCount: 0 };
      Object.assign(current, update.$set);
      return { matchedCount: 1 };
    }
    if (current && current.attempts < filter.attempts.$lt) {
      current.attempts += update.$inc.attempts;
      return { matchedCount: 1 };
    }
    if (!options.upsert) return { matchedCount: 0 };
    if (current) throw new MongoServerError({ code: 11000, message: "Duplicate key" });
    records.set(key, { _id: filter._id, attempts: update.$inc.attempts, ...update.$setOnInsert });
    return { matchedCount: 0, upsertedCount: 1 };
  });
  t.mock.method(Collection.prototype, "insertOne", async function (record) {
    records.set(`${this.collectionName}:${record._id}`, clone(record));
    return { acknowledged: true };
  });
  t.mock.method(Collection.prototype, "findOne", async function (filter) {
    const record = this.collectionName === "users" && filter.email
      ? [...records.values()].find((record) => record.email === filter.email)
      : records.get(`${this.collectionName}:${filter._id}`);
    return record && (!filter.expiresAt || record.expiresAt > filter.expiresAt.$gt) ? clone(record) : null;
  });
  t.mock.method(Collection.prototype, "deleteOne", async function (filter) {
    return { deletedCount: Number(records.delete(`${this.collectionName}:${filter._id}`)) };
  });
});
afterEach(async () => {
  await closePaperDatabase();
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});
function request(path, body, cookie, headers = {}) {
  return new Request(`https://terminal.example${path}`, {
    method: body === undefined ? "GET" : "POST", headers: {
      ...(cookie ? { cookie } : {}), ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function signIn() {
  const response = await login(request("/api/auth/login", { email, password }));
  assert.equal(response.status, 200);
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${terminalCookieName}=`)).split(";")[0];
}

function kiteOnly() {
  process.env.TERMINAL_LOGIN_MODE = "kite";
  process.env.TERMINAL_KITE_USER_ID = "AB1234";
  process.env.TERMINAL_KITE_USER_EMAIL = email;
  process.env.KITE_API_KEY = "test-key";
  process.env.KITE_API_SECRET = "test-secret";
  process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.KITE_REDIRECT_URI = "https://terminal.example/api/kite/session/callback";
}
async function kiteLoginRequest() {
  const response = await beginKite(request("/api/kite/session", {}, undefined, { origin: "https://terminal.example" }));
  assert.equal(response.status, 200);
  const url = new URL((await response.json()).url);
  const state = new URLSearchParams(url.searchParams.get("redirect_params")).get("state");
  const cookie = response.headers.getSetCookie()[0].split(";")[0];
  return new Request(`https://terminal.example/api/kite/session/callback?status=success&request_token=test-token&state=${state}`, { headers: { cookie } });
}

test("Kite-only sign-in creates both sessions for the approved account without a terminal password and supports revocation", async (t) => {
  kiteOnly();
  const callbackRequest = await kiteLoginRequest();
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "success", data: { access_token: "approved-token", user_id: "AB1234" } }));
  const response = await kiteCallback(callbackRequest);
  assert.equal(response.headers.get("location"), "https://terminal.example/");
  const cookies = response.headers.getSetCookie();
  const cookie = cookies.find(value => value.startsWith("terminal-session=")).split(";")[0];
  const brokerCookie = cookies.find(value => value.startsWith("kite-session=")).split(";")[0];
  assert.equal(sessionToken(request("/", undefined, brokerCookie)), "approved-token");
  assert.ok(await terminalSession(request("/", undefined, cookie)));
  assert.equal((await proxy(new NextRequest("https://terminal.example/", { headers: { cookie } }))).headers.get("x-middleware-next"), "1");
  const signedOut = await logout(request("/api/auth/logout", {}, cookie));
  assert.equal(signedOut.status, 200);
  assert.ok(signedOut.headers.getSetCookie().some(value => value.startsWith("kite-oauth=") && value.includes("Max-Age=0")));
  assert.equal(await terminalSession(request("/", undefined, cookie)), null);
});

test("Kite-only mode exposes only login start, rejects password login and still protects data APIs", async () => {
  kiteOnly();
  assert.equal((await login(request("/api/auth/login", { email, password }))).status, 403);
  assert.equal((await proxy(new NextRequest("https://terminal.example/api/kite/session", { method: "POST" }))).headers.get("x-middleware-next"), "1");
  for (const [path, method] of [["/api/kite/session", "DELETE"], ["/api/kite/orders", "POST"], ["/api/auth/session", "GET"]]) {
    assert.equal((await proxy(new NextRequest(`https://terminal.example${path}`, { method }))).status, 401);
  }
  assert.equal((await beginKite(request("/api/kite/session", {}, undefined, { origin: "https://other.example" }))).status, 403);
});

test("unapproved Kite accounts and missing mapped users never receive either session", async (t) => {
  kiteOnly();
  let brokerUser = "OTHER1";
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "success", data: { access_token: "private-token", user_id: brokerUser } }));
  for (const missingUser of [false, true]) {
    if (missingUser) { brokerUser = "AB1234"; records.delete(`users:${userId}`); }
    const response = await kiteCallback(await kiteLoginRequest());
    assert.equal(response.headers.get("location"), "https://terminal.example/login?kite_error=connection-failed");
    assert.ok(!response.headers.getSetCookie().some(value => /^(terminal-session|kite-session)=/.test(value)));
    assert.ok(![...records.keys()].some(key => key.startsWith("terminal_sessions:")));
  }
});

test("Kite-only login fails closed on invalid configuration and invalid OAuth state", async (t) => {
  kiteOnly();
  const callbackRequest = await kiteLoginRequest();
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Must not exchange"); });
  const mismatched = new URL(callbackRequest.url);
  mismatched.searchParams.set("state", "b".repeat(64));
  for (const invalid of [
    new Request(callbackRequest.url),
    new Request(mismatched, { headers: callbackRequest.headers }),
  ]) {
    const response = await kiteCallback(invalid);
    assert.match(response.headers.get("location"), /\/login\?kite_error/);
    assert.ok(!response.headers.getSetCookie().some(value => value.startsWith("terminal-session=")));
  }
  assert.equal(upstream.mock.callCount(), 0);
  delete process.env.TERMINAL_KITE_USER_ID;
  assert.equal((await beginKite(request("/api/kite/session", {}))).status, 503);
  assert.equal((await proxy(new NextRequest("https://terminal.example/api/kite/session", { method: "POST" }))).status, 503);
  process.env.TERMINAL_LOGIN_MODE = "invalid";
  assert.equal((await beginKite(request("/api/kite/session", {}))).status, 503);
});

test("switching login modes or approved Kite account invalidates terminal sessions", async (t) => {
  const passwordCookie = await signIn();
  kiteOnly();
  assert.equal(await terminalSession(request("/", undefined, passwordCookie)), null);
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "success", data: { access_token: "approved-token", user_id: "AB1234" } }));
  const response = await kiteCallback(await kiteLoginRequest());
  const cookie = response.headers.getSetCookie().find(value => value.startsWith("terminal-session=")).split(";")[0];
  assert.ok(await terminalSession(request("/", undefined, cookie)));
  process.env.TERMINAL_KITE_USER_ID = "CD5678";
  assert.equal(await terminalSession(request("/", undefined, cookie)), null);
  process.env.TERMINAL_KITE_USER_ID = "AB1234";
  process.env.TERMINAL_KITE_USER_EMAIL = "different@example.com";
  assert.equal(await terminalSession(request("/", undefined, cookie)), null);
  process.env.TERMINAL_LOGIN_MODE = "password";
  assert.equal(await terminalSession(request("/", undefined, cookie)), null);
});

test("login verifies MongoDB bcrypt credentials without environment administrator settings and stores only a session-token hash", async () => {
  const response = await login(request("/api/auth/login", { email: ` ${email.toUpperCase()} `, password }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const cookies = response.headers.getSetCookie();
  const cookie = cookies.find((item) => item.startsWith(`${terminalCookieName}=`));
  assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
  assert.ok(cookies.some((item) => item.startsWith("kite-session=") && /Max-Age=0/.test(item)));
  const record = [...records.entries()].find(([key]) => key.startsWith("terminal_sessions:"))[1];
  assert.notEqual(record._id, cookie.split(";")[0].split("=")[1]);
  assert.ok(!JSON.stringify(record).includes(password));
  assert.ok(!JSON.stringify(await response.json()).includes(cookie.split("=")[1]));
  assert.ok(await terminalSession(request("/", undefined, cookie.split(";")[0])));
});

test("generic failures do not reveal username validity and five attempts per window are enforced before password work", async () => {
  for (const credentials of [
    { email, password: "wrong" }, { email: "not-an-admin@example.com", password },
    { email, password: "wrong" }, { email, password: "wrong" }, { email, password: "wrong" },
  ]) {
    const response = await login(request("/api/auth/login", credentials));
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "Invalid email or password.");
    assert.equal(response.headers.get("set-cookie"), null);
  }
  const blocked = await login(request("/api/auth/login", { email, password }));
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  now += 900_000;
  assert.equal((await login(request("/api/auth/login", { email, password }))).status, 200);
});

test("concurrent login attempts cannot bypass the persistent global limit", async () => {
  const responses = await Promise.all(Array.from({ length: 10 }, () => login(request("/api/auth/login", { email, password: "incorrect" }))));
  assert.equal(responses.filter((response) => response.status === 401).length, 5);
  assert.equal(responses.filter((response) => response.status === 429).length, 5);
});

test("missing, tampered, expired and revoked sessions fail closed independently of TTL cleanup", async () => {
  assert.equal(await terminalSession(request("/")), null);
  assert.equal(await terminalSession(request("/", undefined, "terminal-session=forged")), null);
  const cookie = await signIn();
  assert.equal((await status(request("/api/auth/session", undefined, cookie))).status, 200);
  now += 8 * 3_600_000 + 1;
  assert.equal((await status(request("/api/auth/session", undefined, cookie))).status, 401);
  now -= 8 * 3_600_000 + 1;
  assert.equal((await logout(request("/api/auth/logout", {}, cookie))).status, 200);
  assert.equal(await terminalSession(request("/", undefined, cookie)), null);
});

test("changing MongoDB credentials, deleting a user or rotating the terminal secret invalidates prior sessions", async () => {
  const cookie = await signIn();
  records.get(`users:${userId}`).passwordHash = await hashTerminalPassword("replacement-password");
  assert.equal(await terminalSession(request("/", undefined, cookie)), null);
  records.get(`users:${userId}`).passwordHash = await hashTerminalPassword(password);
  const next = await signIn();
  process.env.TERMINAL_SESSION_SECRET = randomBytes(48).toString("hex");
  assert.equal(await terminalSession(request("/", undefined, next)), null);
  const latest = await signIn();
  records.delete(`users:${userId}`);
  assert.equal(await terminalSession(request("/", undefined, latest)), null);
});

test("cross-origin and malformed login/logout requests do not create or revoke sessions", async () => {
  const blocked = await login(request("/api/auth/login", { email, password }, undefined, { origin: "https://other.example" }));
  assert.equal(blocked.status, 403);
  assert.equal((await login(request("/api/auth/login", { email, password, role: "admin" }))).status, 400);
  assert.equal((await login(request("/api/auth/login", { email: "invalid", password }))).status, 400);
  assert.equal((await login(request("/api/auth/login", { username: email, password }))).status, 400);
  assert.equal((await login(new Request("https://terminal.example/api/auth/login", { method: "POST", body: "bad json" }))).status, 400);
  const cookie = await signIn();
  assert.equal((await logout(request("/api/auth/logout", {}, cookie, { origin: "https://other.example" }))).status, 403);
  assert.ok(await terminalSession(request("/", undefined, cookie)));
});

test("same-origin browser requests use the actual Host when Next reports an internal hostname, without trusting arbitrary forwarding headers", () => {
  const internal = (origin, extra = {}) => new Request("http://localhost:3107/api/auth/login", {
    headers: { origin, host: "127.0.0.1:3107", ...extra },
  });
  assert.equal(isSameOrigin(internal("http://127.0.0.1:3107")), true);
  assert.equal(isSameOrigin(internal("http://localhost:3107")), false);
  assert.equal(isSameOrigin(internal("https://127.0.0.1:3107")), false);
  assert.equal(isSameOrigin(internal("http://attacker.example", { "x-forwarded-host": "attacker.example" })), false);
  assert.equal(isSameOrigin(internal("null")), false);
  assert.equal(isSameOrigin(internal("not-a-url")), false);
});

test("proxy redirects page requests and denies all data APIs until administrator authentication", async () => {
  const redirect = await proxy(new NextRequest("https://terminal.example/"));
  assert.equal(redirect.status, 307);
  assert.equal(redirect.headers.get("location"), "https://terminal.example/login");
  for (const path of [
    "/api/kite/session", "/api/kite/analysis", "/api/kite/orders", "/api/kite/paper",
    "/api/kite/sentiment", "/api/kite/stream", "/api/auth/session",
  ]) {
    const response = await proxy(new NextRequest(`https://terminal.example${path}`));
    assert.equal(response.status, 401, path);
    assert.equal((await response.json()).terminalAuthRequired, true);
  }
  for (const path of ["/login", "/api/auth/login", "/api/auth/logout"]) {
    assert.equal((await proxy(new NextRequest(`https://terminal.example${path}`))).headers.get("x-middleware-next"), "1");
  }
  const cookie = await signIn();
  const authenticated = await proxy(new NextRequest("https://terminal.example/", { headers: { cookie } }));
  assert.equal(authenticated.headers.get("x-middleware-next"), "1");
  assert.match(authenticated.headers.get("cache-control"), /no-store/);
});

test("MongoDB/configuration failures never bypass authentication or leak credentials", async (t) => {
  t.mock.method(terminalAuthStore, "reserveAttempt", async () => { throw new Error("private-db-password"); });
  const response = await login(request("/api/auth/login", { email, password }));
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes("private-db-password"));
  delete process.env.TERMINAL_SESSION_SECRET;
  assert.equal((await login(request("/api/auth/login", { email, password }))).status, 503);
  const cookie = `terminal-session=${"a".repeat(64)}`;
  assert.equal((await proxy(new NextRequest("https://terminal.example/", { headers: { cookie } }))).status, 503);
});

test("password hashes are salted, malformed hashes are rejected, and plaintext is not embedded", async () => {
  const a = await hashTerminalPassword(password);
  const b = await hashTerminalPassword(password);
  assert.notEqual(a, b);
  assert.ok(!a.includes(password));
  assert.equal(await verifyTerminalPassword(password, a), true);
  assert.equal(await verifyTerminalPassword("incorrect", a), false);
  await assert.rejects(() => verifyTerminalPassword(password, "broken"));
  const long = "a".repeat(72);
  const longHash = await hashTerminalPassword(long);
  assert.equal(await verifyTerminalPassword(`${long}b`, longHash), false);
  await assert.rejects(() => hashTerminalPassword("é".repeat(37)));
});

test("legacy administrator hashes migrate to bcrypt only after verifying the password", async () => {
  const salt = randomBytes(16).toString("hex");
  const legacy = `scrypt:${salt}:${scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`;
  records.get(`users:${userId}`).passwordHash = legacy;
  assert.equal(await terminalUsers.authenticate(email, "wrong"), null);
  assert.equal(records.get(`users:${userId}`).passwordHash, legacy);
  const cookie = await signIn();
  assert.match(records.get(`users:${userId}`).passwordHash, /^\$2b\$12\$/);
  assert.ok(await terminalSession(request("/", undefined, cookie)));
});

test("database user lookup failures and malformed stored hashes fail closed without leaking records", async (t) => {
  records.get(`users:${userId}`).passwordHash = "plaintext-is-not-supported";
  const malformed = await login(request("/api/auth/login", { email, password }));
  assert.equal(malformed.status, 503);
  assert.ok(!(await malformed.text()).includes("plaintext-is-not-supported"));
  t.mock.method(terminalUsers, "authenticate", async () => { throw new Error("private-db-detail"); });
  const unavailable = await login(request("/api/auth/login", { email, password }));
  assert.equal(unavailable.status, 503);
  assert.ok(!(await unavailable.text()).includes("private-db-detail"));
});
