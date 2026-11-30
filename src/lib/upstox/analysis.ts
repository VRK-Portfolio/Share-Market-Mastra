import { loadCandles, loadQuote, UpstoxDataError } from "./api.ts";
import { getFeedInstrument } from "./instruments.ts";
import { upstoxCandleHistorySchema, upstoxFnoCandleHistorySchema, upstoxQuoteSchema, upstoxFnoQuoteSchema, marketAnalysisSchema } from "./market-schemas.ts";
import { calculateIndicators } from "../market/indicators.ts";
import type { FnoInstrument } from "./instrument-schemas.ts";
import type { Interval, MarketSegment } from "../market/types.ts";

export { UpstoxDataError as MarketValidationError };

export async function loadMarketAnalysis(
  token: string,
  selection: { symbol: string; exchange: "NSE" | "BSE"; interval: Interval; segment: MarketSegment },
  signal: AbortSignal,
  instrument?: FnoInstrument,
) {
  const { symbol, exchange, interval, segment } = selection;
  const contract = await getFeedInstrument(symbol, exchange, segment, signal);
  if (!contract) throw new Error("No current Upstox instrument matches this analysis.");
  const end = Date.now();
  const lookbackDays = { "15minute": 14, "1hour": 45, "1day": 179 };
  const [rawQuote, rawCandles] = await Promise.all([
    loadQuote(token, selection, signal).then((body) => ({ body, receivedAt: new Date(Date.now()).toISOString() })),
    loadCandles(token, contract.instrumentKey, interval, end - lookbackDays[interval] * 86_400_000, end, signal),
  ]);
  const quote = (segment === "FNO" ? upstoxFnoQuoteSchema : upstoxQuoteSchema).safeParse(rawQuote.body);
  if (!quote.success) throw new UpstoxDataError("quote", quote.error);
  const history = (segment === "FNO" ? upstoxFnoCandleHistorySchema : upstoxCandleHistorySchema).safeParse(rawCandles);
  if (!history.success) throw new UpstoxDataError("candles", history.error);
  const analysis = marketAnalysisSchema.safeParse({
    ...selection, instrument, fetchedAt: new Date(Date.now()).toISOString(),
    quote: { ...quote.data, ...(quote.data.depth ? { depthFetchedAt: rawQuote.receivedAt } : {}) },
    ...history.data, technical: calculateIndicators(history.data.candles),
  });
  if (!analysis.success) throw new UpstoxDataError("analysis", analysis.error);
  return analysis.data;
}
