import { createHash, createHmac, randomBytes } from "node:crypto";
import { paperDatabase } from "../paper/database.ts";
import { terminalEmailSchema, terminalUsers, type TerminalUser } from "./users.ts";

export const terminalCookieName = "terminal-session";
export const terminalSessionMs = 8 * 60 * 60_000;
export const authResponseHeaders = { "Cache-Control": "no-store, private" };
type SessionRecord = { _id: string; userId: string; version: string; expiresAt: Date };
type AttemptRecord = { _id: string; attempts: number; expiresAt: Date };

export function terminalLoginConfiguration() {
  const mode = process.env.TERMINAL_LOGIN_MODE ?? "password";
  if (mode === "password") return { mode } as const;
  if (mode !== "kite") throw new Error("TERMINAL_LOGIN_MODE must be password or kite.");
  const userId = process.env.TERMINAL_KITE_USER_ID?.trim();
  const email = terminalEmailSchema.safeParse(process.env.TERMINAL_KITE_USER_EMAIL);
  if (!userId || !/^[A-Za-z0-9]{1,32}$/.test(userId) || !email.success) {
    throw new Error("Configure TERMINAL_KITE_USER_ID and TERMINAL_KITE_USER_EMAIL for Kite-only login.");
  }
  return { mode, userId, email: email.data } as const;
}
export function terminalConfiguration() {
  const secret = process.env.TERMINAL_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("Terminal session secret is not configured.");
  }
  const version = createHmac("sha256", secret).update("terminal-login").digest("hex");
  return { secret, version };
}
export function terminalUserVersion(user: TerminalUser) {
  const login = terminalLoginConfiguration();
  const identity = login.mode === "kite" ? `\0kite\0${login.userId}\0${login.email}` : "";
  return createHmac("sha256", terminalConfiguration().secret)
    .update(`${user._id.toHexString()}\0${user.email}\0${user.passwordHash}${identity}`).digest("hex");
}
function tokenHash(token: string) { return createHash("sha256").update(token).digest("hex"); }
function cookieToken(request: Request) {
  const value = request.headers.get("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${terminalCookieName}=`))?.slice(terminalCookieName.length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}
export function terminalCookie(token: string, clear = false) {
  return `${terminalCookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : terminalSessionMs / 1000}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}
export const terminalAuthStore = {
  async reserveAttempt(version: string, now: number) {
    const windowMs = 15 * 60_000;
    const window = Math.floor(now / windowMs);
    const collection = (await paperDatabase()).collection<AttemptRecord>("terminal_login_attempts");
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    const filter = { _id: `${version}:${window}`, attempts: { $lt: 5 } };
    const update = { $inc: { attempts: 1 }, $setOnInsert: { expiresAt: new Date((window + 1) * windowMs) } };
    try {
      await collection.updateOne(filter, update, { upsert: true, maxTimeMS: 8000 });
      return true;
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== 11000) throw error;
      const result = await collection.updateOne(filter, update, { maxTimeMS: 8000 });
      return result.matchedCount === 1;
    }
  },
  async create(user: TerminalUser, now: number) {
    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(now + terminalSessionMs);
    const collection = (await paperDatabase()).collection<SessionRecord>("terminal_sessions");
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await collection.insertOne({ _id: tokenHash(token), userId: user._id.toHexString(), version: terminalUserVersion(user), expiresAt });
    return { token, expiresAt };
  },
  async find(token: string, now: number) {
    const collection = (await paperDatabase()).collection<SessionRecord>("terminal_sessions");
    const record = await collection.findOne({ _id: tokenHash(token), expiresAt: { $gt: new Date(now) } }, { maxTimeMS: 8000 });
    if (!record || !record.userId) return null;
    const user = await terminalUsers.findById(record.userId);
    return user && record.version === terminalUserVersion(user) ? { expiresAt: record.expiresAt.toISOString() } : null;
  },
  async remove(token: string) {
    await (await paperDatabase()).collection<SessionRecord>("terminal_sessions").deleteOne({ _id: tokenHash(token) });
  },
};
export async function terminalSession(request: Request) {
  const token = cookieToken(request);
  if (!token) return null;
  terminalConfiguration();
  return terminalAuthStore.find(token, Date.now());
}
export async function revokeTerminalSession(request: Request) {
  const token = cookieToken(request);
  if (token) await terminalAuthStore.remove(token);
}
export function authFailure() {
  console.error("Terminal authentication is unavailable. Check terminal login configuration and MongoDB connectivity.");
  return Response.json({ error: "Terminal login is unavailable. Check server terminal login configuration and MongoDB connectivity." }, {
    status: 503, headers: authResponseHeaders,
  });
}
