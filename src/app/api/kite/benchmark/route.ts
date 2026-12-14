import { z } from "zod";
import { brokerErrorResponse, brokerJson, requireBrokerSession } from "../../../../lib/broker/client.ts";
import { getIndexInstruments } from "../../../../lib/broker/instruments.ts";
import { stockSymbolSchema } from "../../../../lib/broker/instrument-schemas.ts";
import { benchmarkSnapshotSchema } from "../../../../lib/broker/benchmark-schemas.ts";
import { brokerQuoteSchema } from "../../../../lib/broker/market-schemas.ts";
import { sessionResponseHeaders } from "../../../../lib/broker/session.ts";

export const maxDuration = 60;
const requestSchema = z.object({
  symbol: stockSymbolSchema.optional(), exchange: z.enum(["NSE", "BSE"]).default("NSE"),
});

export async function GET(request: Request) {
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;
  const params = new URL(request.url).searchParams;
  const parsed = requestSchema.safeParse({
    symbol: params.get("symbol") ?? undefined, exchange: params.get("exchange") ?? undefined,
  });
  if (!parsed.success) return Response.json({ error: "Select a valid index symbol and exchange." }, {
    status: 400, headers: sessionResponseHeaders,
  });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(55_000)]);
  try {
    const { symbol, exchange } = parsed.data;
    const indices = await getIndexInstruments(exchange, signal, token);
    if (!symbol) return Response.json({ indices }, { headers: sessionResponseHeaders });
    const index = indices.find((item) => item.tradingSymbol === symbol);
    if (!index) return Response.json({ error: "This symbol is not a verified index in Kite's instrument catalogue." }, {
      status: 404, headers: sessionResponseHeaders,
    });
    const url = new URL("https://broker.internal/quotes");
    url.search = new URLSearchParams({ exchange, segment: "CASH", trading_symbol: symbol }).toString();
    const raw = await brokerJson(url, token, "sector benchmark quote", signal);
    const receivedAt = new Date(Date.now()).toISOString();
    const quote = brokerQuoteSchema.parse(raw);
    const snapshot = benchmarkSnapshotSchema.parse({
      symbol, exchange, name: index.name, price: quote.price, previousClose: quote.previousClose,
      lastTradeTime: quote.lastTradeTime, fetchedAt: receivedAt,
      quoteTime: quote.quoteTime,
    });
    return Response.json(snapshot, { headers: sessionResponseHeaders });
  } catch (error) {
    return brokerErrorResponse(error, "Unable to load or validate the sector-index benchmark. Retry index selection or refresh.");
  }
}
