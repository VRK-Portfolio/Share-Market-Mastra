import { createOAuthState, oauthConfiguration } from "../../../../lib/upstox/oauth.ts";
import { isSameOrigin, sessionResponseHeaders } from "../../../../lib/upstox/session.ts";

export async function POST(request: Request) {
  if (!request.headers.has("origin") || !isSameOrigin(request)) return Response.json({
    error: "A same-origin request is required to start Upstox login.",
  }, { status: 403, headers: sessionResponseHeaders });
  try {
    const config = oauthConfiguration();
    if (new URL(config.redirectUri).origin !== new URL(request.url).origin) throw new Error("The configured Upstox redirect origin must match this terminal.");
    const { state, cookie } = createOAuthState();
    const url = new URL("https://api.upstox.com/v2/login/authorization/dialog");
    url.search = new URLSearchParams({ response_type: "code", client_id: config.apiKey, redirect_uri: config.redirectUri, state }).toString();
    return Response.json({ url: url.href }, { headers: { ...sessionResponseHeaders, "Set-Cookie": cookie } });
  } catch (error) {
    console.error("Upstox OAuth configuration failed.");
    return Response.json({ error: error instanceof Error ? error.message : "Upstox OAuth is not configured." },
      { status: 503, headers: sessionResponseHeaders });
  }
}
