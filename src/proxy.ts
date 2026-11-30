import { NextResponse } from "next/server.js";
import type { NextRequest } from "next/server.js";
import { clearSessionCookie, sessionConfigurationError, sessionResponseHeaders, sessionToken } from "./lib/upstox/session.ts";
import { UpstoxAccountInactiveError, upstoxAccountIdentity } from "./lib/upstox/identity.ts";
import { UpstoxHttpError, upstoxErrorResponse } from "./lib/upstox/client.ts";

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === "/api/upstox/auth" || path === "/api/upstox/auth/callback" ||
    path === "/api/upstox/session/status" || path === "/api/upstox/session" && request.method !== "GET") {
    return NextResponse.next();
  }
  const unauthenticated = () => {
    const response = path === "/login" ? NextResponse.next() : path.startsWith("/api/")
      ? Response.json({ error: "Sign in with Upstox to continue.", upstoxAuthRequired: true },
        { status: 401, headers: sessionResponseHeaders })
      : NextResponse.redirect(new URL("/login", request.url));
    response.headers.set("Set-Cookie", clearSessionCookie());
    response.headers.set("Cache-Control", "no-store, private");
    return response;
  };
  let token: string | null;
  try { token = sessionToken(request); }
  catch { return sessionConfigurationError(); }
  if (!token) return unauthenticated();
  try {
    await upstoxAccountIdentity(token, AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
    const response = path === "/login" ? NextResponse.redirect(new URL("/", request.url)) : NextResponse.next();
    response.headers.set("Cache-Control", "no-store, private");
    return response;
  } catch (error) {
    if (error instanceof UpstoxAccountInactiveError || error instanceof UpstoxHttpError && error.status === 401) return unauthenticated();
    return upstoxErrorResponse(error, "Unable to verify your Upstox login. Retry when account verification is available.");
  }
}
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)"],
};
