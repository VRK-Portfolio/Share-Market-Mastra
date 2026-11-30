import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sessionKey } from "./session.ts";

const stateCookieName = "upstox-oauth";
const secure = () => process.env.NODE_ENV === "production" ? "; Secure" : "";
const stateSchema = z.object({ state: z.string().regex(/^[a-f0-9]{64}$/), createdAt: z.number().int().positive() });

export function oauthConfiguration() {
  const { UPSTOX_API_KEY: apiKey, UPSTOX_API_SECRET: apiSecret, UPSTOX_REDIRECT_URI: redirectUri } = process.env;
  if (!apiKey || !apiSecret || !redirectUri) throw new Error("Set UPSTOX_API_KEY, UPSTOX_API_SECRET and UPSTOX_REDIRECT_URI on the server.");
  const url = new URL(redirectUri);
  if (url.pathname !== "/api/upstox/auth/callback" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) {
    throw new Error("UPSTOX_REDIRECT_URI must be an HTTPS /api/upstox/auth/callback URL (HTTP localhost is allowed for development).");
  }
  sessionKey();
  return { apiKey, apiSecret, redirectUri };
}

export function createOAuthState(now = Date.now()) {
  const state = randomBytes(32).toString("hex");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sessionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ state, createdAt: now })), cipher.final()]);
  const value = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  return { state, cookie: `${stateCookieName}=${value}; Path=/api/upstox/auth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secure()}` };
}

export function clearOAuthState() {
  return `${stateCookieName}=; Path=/api/upstox/auth/callback; HttpOnly; SameSite=Lax; Max-Age=0${secure()}`;
}

export function verifyOAuthState(request: Request, now = Date.now()) {
  const state = new URL(request.url).searchParams.get("state");
  const value = request.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(`${stateCookieName}=`))?.slice(stateCookieName.length + 1);
  if (!state || !/^[a-f0-9]{64}$/.test(state) || !value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Upstox login state is missing or invalid. Start login again.");
  }
  let decoded: unknown;
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.length <= 28) throw new Error("Invalid state cookie.");
    const decipher = createDecipheriv("aes-256-gcm", sessionKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    decoded = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
  } catch { throw new Error("Upstox login state could not be verified. Start login again."); }
  const result = stateSchema.parse(decoded);
  if (!timingSafeEqual(Buffer.from(state), Buffer.from(result.state)) ||
    now - result.createdAt > 600_000 || result.createdAt > now + 5000) throw new Error("Upstox login state expired or does not match. Start login again.");
}
