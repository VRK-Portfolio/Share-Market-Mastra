import { z } from "zod";
import { loadProfile } from "../../../../lib/upstox/api.ts";
import { upstoxErrorResponse, upstoxJson, requireUpstoxSession } from "../../../../lib/upstox/client.ts";
import { clearSessionCookie, isSameOrigin, sessionConfigurationError, sessionCookie, sessionResponseHeaders } from "../../../../lib/upstox/session.ts";

export async function GET(request: Request) {
  const authorization = request.headers.get("authorization");
  const token = authorization && /^Bearer\s+\S+$/i.test(authorization)
    ? authorization.replace(/^Bearer\s+/i, "") : requireUpstoxSession(request);
  if (token instanceof Response) return token;
  const orderId = new URL(request.url).searchParams.get("order_id");
  if (!orderId || !/^[A-Za-z0-9_-]{1,100}$/.test(orderId)) return Response.json({
    error: "A valid Upstox order_id is required.",
  }, { status: 400, headers: sessionResponseHeaders });
  try {
    const url = new URL("https://api.upstox.com/v2/order/details");
    url.searchParams.set("order_id", orderId);
    return Response.json(await upstoxJson(url, token, "order details", AbortSignal.any([request.signal, AbortSignal.timeout(15_000)])),
      { headers: sessionResponseHeaders });
  } catch (error) { return upstoxErrorResponse(error, "Unable to fetch Upstox order details."); }
}

// Manual tokens remain available for controlled local/sandbox use; OAuth is the default UI.
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin requests are not allowed." },
    { status: 403, headers: sessionResponseHeaders });
  let body: unknown;
  try { body = await request.json(); }
  catch { return Response.json({ error: "A JSON request body is required." }, { status: 400, headers: sessionResponseHeaders }); }
  const parsed = z.object({ accessToken: z.string().regex(/^[\x21-\x7E]{1,3000}$/) }).strict().safeParse(body);
  if (!parsed.success) return Response.json({ error: "Enter a valid access token without the Bearer prefix." },
    { status: 400, headers: sessionResponseHeaders });
  let cookie: string;
  try { cookie = sessionCookie(parsed.data.accessToken); }
  catch { return sessionConfigurationError(); }
  try {
    const profile = await loadProfile(parsed.data.accessToken, AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]));
    if (!profile.data.is_active) return Response.json({ error: "The Upstox account is inactive." }, { status: 403, headers: sessionResponseHeaders });
    return Response.json({ connected: true }, { headers: { ...sessionResponseHeaders, "Set-Cookie": cookie } });
  } catch (error) { return upstoxErrorResponse(error, "Unable to verify the Upstox connection."); }
}

export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin requests are not allowed." },
    { status: 403, headers: sessionResponseHeaders });
  return Response.json({ connected: false }, { headers: { ...sessionResponseHeaders, "Set-Cookie": clearSessionCookie() } });
}
