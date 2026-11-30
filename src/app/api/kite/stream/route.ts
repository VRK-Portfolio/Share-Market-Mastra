import { getFeedInstrument } from "../../../../lib/broker/instruments.ts";
import { feedSelectionsSchema } from "../../../../lib/broker/live-schemas.ts";
import { brokerErrorResponse, brokerJson, requireBrokerSession } from "../../../../lib/broker/client.ts";
import { isSameOrigin, sessionResponseHeaders } from "../../../../lib/broker/session.ts";
import { kiteConfiguration } from "../../../../lib/kite/http.ts";

export async function GET(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin feed access is not allowed." }, { status: 403, headers: sessionResponseHeaders });
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;
  const params = new URL(request.url).searchParams;
  let input: unknown;
  try {
    input = params.has("instruments") ? JSON.parse(params.get("instruments") ?? "") :
      [{ symbol: params.get("symbol"), exchange: params.get("exchange") ?? "NSE", segment: params.get("segment") ?? "CASH" }];
  } catch { return Response.json({ error: "Send valid instrument selections." }, { status: 400, headers: sessionResponseHeaders }); }
  const parsed = feedSelectionsSchema.safeParse(input);
  if (!parsed.success) return Response.json({ error: "Choose 1-50 supported instruments." }, { status: 400, headers: sessionResponseHeaders });
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]);
    await brokerJson(new URL("https://broker.internal/profile"), token, "feed authorization", signal);
    const selected = [...new Map(parsed.data.map(item => [`${item.exchange}:${item.segment}:${item.symbol}`, item])).values()];
    const instruments = await Promise.all(selected.map(item => getFeedInstrument(item.symbol, item.exchange, item.segment, signal, token)));
    if (instruments.some(item => !item)) return Response.json({ error: "An instrument is missing, expired or unsupported in Kite." }, { status: 404, headers: sessionResponseHeaders });
    return Response.json({ apiKey: kiteConfiguration().apiKey, accessToken: token, instruments }, {
      headers: { ...sessionResponseHeaders, "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) { return brokerErrorResponse(error, "Kite streaming authorization failed. Check server configuration, daily login and Connect subscription."); }
}
