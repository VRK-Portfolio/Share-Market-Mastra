import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { randomBytes } from "node:crypto";
import { sessionCookie, sessionToken } from "../src/lib/broker/session.ts";

const original = process.env.KITE_SESSION_SECRET;
beforeEach(() => { process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex"); });
afterEach(() => { if (original === undefined) delete process.env.KITE_SESSION_SECRET; else process.env.KITE_SESSION_SECRET = original; });
test("Kite sessions are encrypted HttpOnly cookies and ignore old Broker cookies", () => {
  const cookie = sessionCookie("private-token");
  assert.match(cookie, /^kite-session=/);
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.ok(!cookie.includes("private-token"));
  assert.equal(sessionToken(new Request("https://terminal.test", { headers: { cookie } })), "private-token");
  assert.equal(sessionToken(new Request("https://terminal.test", { headers: { cookie: cookie.replace("kite-session", "broker-session") } })), null);
});
test("tampering and key rotation invalidate broker sessions", () => {
  const cookie = sessionCookie("private-token").split(";")[0];
  assert.equal(sessionToken(new Request("https://terminal.test", { headers: { cookie: cookie + "a" } })), null);
  process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex");
  assert.equal(sessionToken(new Request("https://terminal.test", { headers: { cookie } })), null);
});
