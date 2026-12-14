import type { BenchmarkSnapshot } from "../broker/benchmark-schemas.ts";
import { freshLivePrice, livePriceKey } from "./live-prices.ts";
import type { ObservedPrice } from "./live-prices.ts";
import { regularMarketSession } from "./market-session.ts";

export function indexTickerQuote(snapshot: BenchmarkSnapshot, tick: ObservedPrice | undefined, now: number) {
  const baselineTime = snapshot.quoteTime ?? snapshot.lastTradeTime;
  const streamed = baselineTime !== null && freshLivePrice(tick, now) &&
    livePriceKey(tick) === livePriceKey({ ...snapshot, segment: "CASH" }) &&
    tick.tradeTime >= baselineTime &&
    regularMarketSession(tick.tradeTime).date === regularMarketSession(baselineTime).date ? tick : null;
  const price = streamed?.price ?? snapshot.price;
  const quoteTime = streamed?.tradeTime ?? baselineTime;
  const fresh = quoteTime !== null && Number.isSafeInteger(quoteTime) &&
    quoteTime <= now + 5000 && now - quoteTime <= 60_000 &&
    regularMarketSession(quoteTime).date === regularMarketSession(now).date;
  const change = price - snapshot.previousClose;
  return {
    price, change, changePercent: change / snapshot.previousClose * 100, quoteTime, fresh,
    source: streamed ? "Live" : "Snapshot",
    direction: !fresh ? "Stale" : change > 0 ? "Bullish" : change < 0 ? "Bearish" : "Flat",
  };
}
