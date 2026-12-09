import { BrokerHttpError, brokerErrorResponse, brokerJson, requireBrokerSession } from "../../../../lib/broker/client.ts";
import { currentIstDate, getFnoInstruments, getOptionGuideUnderlyings } from "../../../../lib/broker/instruments.ts";
import { brokerQuoteSchema } from "../../../../lib/broker/market-schemas.ts";
import { optionOpportunityRequestSchema, optionOpportunityResponseSchema } from "../../../../lib/broker/option-opportunity-schemas.ts";
import { sessionResponseHeaders } from "../../../../lib/broker/session.ts";
import { freshOptionTimestamp } from "../../../../lib/market/option-analytics.ts";
import { calculateOptionOpportunity } from "../../../../lib/market/option-opportunities.ts";

export const maxDuration = 60;

export async function GET(request: Request) {
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;
  const params = new URL(request.url).searchParams;
  const parsed = optionOpportunityRequestSchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return Response.json({ error: "Choose an underlying, exchange, target (1%-500%), stop (1%-99%), rate (-20%-50%) and dividend (0%-50%)." },
    { status: 400, headers: sessionResponseHeaders });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]);
  try {
    const { exchange, underlying, targetPercent, stopPercent, ratePercent, dividendPercent } = parsed.data;
    const [catalog, underlyings] = await Promise.all([
      getFnoInstruments(signal, token), getOptionGuideUnderlyings(exchange, signal, token),
    ]);
    const selection = underlyings.find(item => item.underlying === underlying);
    if (!selection) return Response.json({ error: "No unique verified stock/index matches this option underlying." },
      { status: 404, headers: sessionResponseHeaders });
    if (selection.index.instrumentType !== "IDX") return Response.json({ error: "The opportunity scanner supports index options only. Use manual contract search for stock options." },
      { status: 400, headers: sessionResponseHeaders });
    const quote = async (symbol: string, segment: "CASH" | "FNO") => {
      const url = new URL("https://broker.internal/quotes");
      url.search = new URLSearchParams({ exchange, segment, trading_symbol: symbol }).toString();
      return brokerQuoteSchema.parse(await brokerJson(url, token, "option opportunity quote", signal));
    };
    const spot = await quote(selection.index.tradingSymbol, "CASH");
    if (!freshOptionTimestamp(spot.lastTradeTime, Date.now()) || spot.price <= 0) {
      return Response.json({ error: "Underlying spot needs a positive same-day trade less than 60 seconds old. Scan during live market hours." },
        { status: 422, headers: sessionResponseHeaders });
    }
    const options = catalog.filter(item => item.exchange === exchange && item.underlying === underlying &&
      item.instrumentType !== "FUT" && item.expiry >= currentIstDate() &&
      Date.parse(`${item.expiry}T15:30:00+05:30`) > Date.now());
    const contracts = (["CE", "PE"] as const).flatMap(type => {
      const side = options.filter(item => item.instrumentType === type);
      const expiry = side.map(item => item.expiry).sort()[0];
      return side.filter(item => item.expiry === expiry && item.strikePrice !== null)
        .sort((a, b) => Math.abs(a.strikePrice! - spot.price) - Math.abs(b.strikePrice! - spot.price) ||
          a.strikePrice! - b.strikePrice! || a.tradingSymbol.localeCompare(b.tradingSymbol)).slice(0, 3);
    });
    const results = await Promise.all(contracts.map(async instrument => {
      try {
        const premium = await quote(instrument.tradingSymbol, "FNO");
        const computedAt = Date.now();
        const estimate = calculateOptionOpportunity({
          instrument, now: computedAt, premium: premium.price, premiumTime: premium.lastTradeTime,
          spot: spot.price, spotTime: spot.lastTradeTime, entryPremium: premium.price, lots: 1,
          ratePercent, dividendPercent, ivPercent: null,
        }, targetPercent, stopPercent);
        return { opportunity: {
          instrument, premium: premium.price, spot: spot.price, premiumTime: premium.lastTradeTime,
          spotTime: spot.lastTradeTime, computedAt, ...estimate,
        } };
      } catch (error) {
        if (signal.aborted || error instanceof BrokerHttpError && [401, 403, 429].includes(error.status)) throw error;
        console.error("Option opportunity unavailable:", instrument.tradingSymbol,
          error instanceof Error ? error.message : "Invalid quote or model inputs.");
        return { unavailable: { symbol: instrument.tradingSymbol,
          reason: error instanceof BrokerHttpError ? error.message
            : error instanceof Error && error.name !== "ZodError" ? error.message : "Invalid option quote; model estimate unavailable." } };
      }
    }));
    return Response.json(optionOpportunityResponseSchema.parse({
      underlying, exchange,
      opportunities: results.flatMap(result => result.opportunity ? [result.opportunity] : []),
      unavailable: results.flatMap(result => result.unavailable ? [result.unavailable] : []),
    }), { headers: sessionResponseHeaders });
  } catch (error) {
    return brokerErrorResponse(error, "Unable to scan option contracts. Refresh and retry.");
  }
}
