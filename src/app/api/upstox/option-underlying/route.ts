import { z } from "zod";
import { upstoxErrorResponse, requireUpstoxSession } from "../../../../lib/upstox/client.ts";
import { loadQuote } from "../../../../lib/upstox/api.ts";
import { currentIstDate, getFnoInstruments, getOptionUnderlyingInstrument } from "../../../../lib/upstox/instruments.ts";
import { stockSymbolSchema } from "../../../../lib/upstox/instrument-schemas.ts";
import { upstoxQuoteSchema } from "../../../../lib/upstox/market-schemas.ts";
import { optionUnderlyingSnapshotSchema } from "../../../../lib/upstox/option-analytics-schemas.ts";
import { sessionResponseHeaders } from "../../../../lib/upstox/session.ts";

export const maxDuration = 60;
const requestSchema = z.object({ symbol: stockSymbolSchema, exchange: z.enum(["NSE", "BSE"]).default("NSE") });

export async function GET(request: Request) {
  const token = requireUpstoxSession(request);
  if (token instanceof Response) return token;
  const params = new URL(request.url).searchParams;
  const parsed = requestSchema.safeParse({ symbol: params.get("symbol"), exchange: params.get("exchange") ?? undefined });
  if (!parsed.success) return Response.json({ error: "Select an exact option contract and valid exchange." },
    { status: 400, headers: sessionResponseHeaders });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
  try {
    const contract = (await getFnoInstruments(signal)).find(item => item.tradingSymbol === parsed.data.symbol &&
      item.exchange === parsed.data.exchange && item.instrumentType !== "FUT" && item.expiry >= currentIstDate());
    if (!contract) return Response.json({ error: "The option is missing, expired or is a future. Choose an available CE/PE contract." },
      { status: 404, headers: sessionResponseHeaders });
    const underlying = await getOptionUnderlyingInstrument(contract, signal);
    if (!underlying) return Response.json({ error: "No unique verified CASH stock/index matches the option underlying. Greeks are unavailable; no spot symbol is guessed." },
      { status: 404, headers: sessionResponseHeaders });
    const quote = upstoxQuoteSchema.parse(await loadQuote(token, {
      exchange: underlying.exchange, segment: "CASH", symbol: underlying.tradingSymbol,
    }, signal));
    return Response.json(optionUnderlyingSnapshotSchema.parse({
      contract, underlying, quote: {
        symbol: underlying.tradingSymbol, exchange: underlying.exchange, name: underlying.name,
        price: quote.price, previousClose: quote.previousClose, lastTradeTime: quote.lastTradeTime, fetchedAt: new Date().toISOString(),
      },
    }), { headers: sessionResponseHeaders });
  } catch (error) {
    return upstoxErrorResponse(error, "Unable to load or validate the option underlying. Retry; model analytics are unavailable.");
  }
}
