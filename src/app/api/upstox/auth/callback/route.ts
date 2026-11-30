import { z } from "zod";
import { clearOAuthState, oauthConfiguration, verifyOAuthState } from "../../../../../lib/upstox/oauth.ts";
import { sessionCookie, sessionResponseHeaders } from "../../../../../lib/upstox/session.ts";
import { loadProfile } from "../../../../../lib/upstox/api.ts";

export async function GET(request: Request) {
  const location = new URL("/", request.url);
  const headers = new Headers(sessionResponseHeaders);
  headers.append("Set-Cookie", clearOAuthState());
  try {
    verifyOAuthState(request);
    const { apiKey, apiSecret, redirectUri } = oauthConfiguration();
    const params = new URL(request.url).searchParams;
    if (params.has("error")) throw new Error("Authorization was declined.");
    const code = params.get("code");
    if (!code || code.length > 3000) throw new Error("Authorization code is missing.");
    const response = await fetch("https://api.upstox.com/v2/login/authorization/token", {
      method: "POST", cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: apiKey, client_secret: apiSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    });
    if (!response.ok) throw new Error("Upstox token exchange failed.");
    const token = z.object({ access_token: z.string().regex(/^[\x21-\x7E]{1,3000}$/) }).parse(await response.json()).access_token;
    const profile = await loadProfile(token, AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
    if (!profile.data.is_active) throw new Error("Account is inactive.");
    headers.append("Set-Cookie", sessionCookie(token));
    location.searchParams.set("upstox", "connected");
  } catch {
    console.error("Upstox OAuth login failed; no session was created.");
    location.pathname = "/login";
    location.searchParams.set("upstox", "error");
  }
  headers.set("Location", location.href);
  return new Response(null, { status: 303, headers });
}
