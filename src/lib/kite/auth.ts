import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { kiteConfiguration, KiteError } from "./http.ts";
import { sessionCookie, sessionToken } from "../broker/session.ts";
import { terminalAuthStore, terminalCookie, terminalCookieName, terminalLoginConfiguration, terminalSession } from "../auth/session.ts";
import { terminalUsers } from "../auth/users.ts";

const stateCookieName = "kite-oauth";
const stateSchema = z.object({ nonce: z.string().regex(/^[a-f0-9]{64}$/), terminalToken: z.string().regex(/^[a-f0-9]{64}$/).optional(), expires: z.number() });
export const clearOAuthCookie = () => `${stateCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
export function kiteRedirectUri() {
  const value = process.env.KITE_REDIRECT_URI;
  if (!value) throw new KiteError(503, "Configure KITE_REDIRECT_URI to your registered /api/kite/session/callback URL.");
  const url = new URL(value);
  if (url.pathname !== "/api/kite/session/callback" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) {
    throw new KiteError(503, "KITE_REDIRECT_URI must be the registered HTTPS Kite callback (HTTP is allowed only on localhost).");
  }
  return url;
}
export async function beginKiteLogin(request: Request) {
  const login = terminalLoginConfiguration();
  let terminalToken: string | undefined;
  if (login.mode === "password") {
    if (!await terminalSession(request)) throw new KiteError(401, "Sign in to the terminal first.");
    terminalToken = request.headers.get("cookie")?.split(";").map(value => value.trim())
      .find(value => value.startsWith(`${terminalCookieName}=`))?.slice(terminalCookieName.length + 1);
    if (!terminalToken || !/^[a-f0-9]{64}$/.test(terminalToken)) throw new KiteError(401, "Sign in to the terminal first.");
  }
  kiteRedirectUri();
  const { apiKey } = kiteConfiguration();
  const nonce = randomBytes(32).toString("hex");
  const cookie = `${sessionCookie(JSON.stringify({ nonce, terminalToken, expires: Date.now() + 600_000 }), stateCookieName, "Lax")}; Max-Age=600`;
  const url = new URL("https://kite.zerodha.com/connect/login");
  url.search = new URLSearchParams({ v: "3", api_key: apiKey, redirect_params: new URLSearchParams({ state: nonce }).toString() }).toString();
  return { cookie, url: url.toString() };
}
export async function completeKiteLogin(request: Request) {
  const params = new URL(request.url).searchParams;
  const raw = sessionToken(request, stateCookieName);
  if (!raw) throw new KiteError(400, "Kite login expired. Start Connect Kite again.");
  const state = stateSchema.parse(JSON.parse(raw));
  const actual = params.get("state") ?? "";
  if (!/^[a-f0-9]{64}$/.test(actual) || !timingSafeEqual(Buffer.from(actual), Buffer.from(state.nonce)) || state.expires <= Date.now()) {
    throw new KiteError(400, "Kite login state is invalid or expired.");
  }
  const login = terminalLoginConfiguration();
  if (login.mode === "password") {
    if (!state.terminalToken) throw new KiteError(401, "Start a new Kite connection after signing in to the terminal.");
    const terminalRequest = new Request(request.url, { headers: { cookie: `${terminalCookieName}=${state.terminalToken}` } });
    if (!await terminalSession(terminalRequest)) throw new KiteError(401, "Your terminal login expired. Sign in again.");
  } else if (state.terminalToken) {
    throw new KiteError(400, "Login mode changed. Start a new Kite login.");
  }
  if (params.get("status") !== "success") throw new KiteError(400, "Kite login was not approved.");
  const requestToken = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/).parse(params.get("request_token"));
  const { apiKey, apiSecret } = kiteConfiguration();
  const checksum = createHash("sha256").update(apiKey + requestToken + apiSecret).digest("hex");
  const response = await fetch("https://api.kite.trade/session/token", {
    method: "POST", cache: "no-store", headers: { "X-Kite-Version": "3", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum }).toString(),
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) throw new KiteError(502, "Kite could not complete authentication. Start a new connection; request tokens are single-use.");
  const result = z.object({ status: z.literal("success"), data: z.object({ access_token: z.string().regex(/^[A-Za-z0-9_-]{1,3000}$/), user_id: z.string().min(1) }) }).parse(await response.json());
  let terminalToken = state.terminalToken;
  if (login.mode === "kite") {
    if (result.data.user_id !== login.userId) throw new KiteError(403, "This Kite account is not approved for terminal access.");
    const user = await terminalUsers.findByEmail(login.email);
    if (!user) throw new KiteError(503, "The approved terminal user does not exist. Run terminal login setup.");
    terminalToken = (await terminalAuthStore.create(user, Date.now())).token;
  }
  if (!terminalToken) throw new KiteError(401, "Terminal authentication could not be completed.");
  return { brokerCookie: sessionCookie(result.data.access_token), terminalCookie: terminalCookie(terminalToken) };
}
