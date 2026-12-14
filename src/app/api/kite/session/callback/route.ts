import { clearOAuthCookie, completeKiteLogin, kiteRedirectUri } from "../../../../../lib/kite/auth.ts";
import { terminalLoginConfiguration } from "../../../../../lib/auth/session.ts";

export async function GET(request: Request) {
  const headers = new Headers({ "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" });
  headers.append("Set-Cookie", clearOAuthCookie());
  let destination: URL;
  try { destination = new URL("/", kiteRedirectUri()); } catch {
    return Response.json({ error: "Kite callback URL is not configured correctly." }, { status: 503, headers });
  }
  try {
    const cookies = await completeKiteLogin(request);
    headers.append("Set-Cookie", cookies.brokerCookie);
    headers.append("Set-Cookie", cookies.terminalCookie);
  } catch {
    console.error("Kite callback verification failed. No broker token or callback parameters are logged.");
    try {
      if (terminalLoginConfiguration().mode === "kite") destination.pathname = "/login";
    } catch {
      console.error("Terminal login mode is not configured correctly.");
      destination.pathname = "/login";
    }
    destination.searchParams.set("kite_error", "connection-failed");
  }
  headers.set("Location", destination.toString());
  return new Response(null, { status: 303, headers });
}
