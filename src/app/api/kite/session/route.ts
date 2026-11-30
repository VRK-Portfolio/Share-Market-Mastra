import { beginKiteLogin, clearOAuthCookie } from "../../../../lib/kite/auth.ts";
import { KiteError } from "../../../../lib/kite/http.ts";
import { clearSessionCookie, isSameOrigin, sessionResponseHeaders } from "../../../../lib/broker/session.ts";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin connections are not allowed." }, { status: 403, headers: sessionResponseHeaders });
  try {
    const login = await beginKiteLogin(request);
    return Response.json({ url: login.url }, { headers: { ...sessionResponseHeaders, "Set-Cookie": login.cookie } });
  } catch (error) {
    console.error("Kite login could not be started. Check server configuration and terminal session.");
    return Response.json({ error: error instanceof KiteError ? error.message : "Unable to start Kite login. Check KITE_SESSION_SECRET and MongoDB connectivity." },
      { status: error instanceof KiteError ? error.status : 503, headers: sessionResponseHeaders });
  }
}
export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin connections are not allowed." }, { status: 403, headers: sessionResponseHeaders });
  const headers = new Headers(sessionResponseHeaders);
  headers.append("Set-Cookie", clearSessionCookie());
  headers.append("Set-Cookie", clearOAuthCookie());
  return Response.json({ connected: false }, { headers });
}
