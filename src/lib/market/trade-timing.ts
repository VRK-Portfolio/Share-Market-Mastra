import { intradayEntryCutoff, regularMarketSession } from "./market-session.ts";
import type { BacktestTrade } from "./backtest.ts";
import type { TechnicalVerdict } from "./technical-verdict.ts";
import type { MarketAnalysis } from "./types.ts";

const minute = 60_000;
const intervals = { "15minute": 15, "1hour": 60, "1day": 375 };
const quantile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * fraction;
  return sorted[Math.floor(index)] + (sorted[Math.ceil(index)] - sorted[Math.floor(index)]) * (index % 1);
};

function nextSession(time: number) {
  let next = regularMarketSession(time + 86_400_000);
  while (next.phase === "weekend") next = regularMarketSession(next.opensAt + 86_400_000);
  return next.opensAt;
}

function afterTradingMinutes(start: number, minutes: number) {
  let at = start;
  let remaining = minutes * minute;
  while (remaining > 0) {
    const available = regularMarketSession(at).closesAt - at;
    if (remaining <= available) return at + remaining;
    remaining -= available;
    at = nextSession(at);
  }
  return at;
}

export function calculateTradeTiming(analysis: MarketAnalysis, plan: TechnicalVerdict,
  history: { error: string | null; trades: BacktestTrade[] }, entryAllowed: boolean, now = Date.now()) {
  const unavailable = (reason: string, entryAt: number | null = null, samples = 0) =>
    ({ entryAt, exitFromAt: null, exitThroughAt: null, samples, reason });
  if (!Number.isFinite(now) || now <= 0 || now > 8_640_000_000_000_000 - 30 * 86_400_000) {
    return unavailable("A valid current time is required.");
  }
  const session = regularMarketSession(now);
  const age = analysis.quote.lastTradeTime === null ? Infinity : now - analysis.quote.lastTradeTime;
  if (!entryAllowed || !plan.dataReady || plan.decision === "HOLD" || plan.exitOnly) {
    return unavailable("No timing prediction until an entry setup is confirmed.");
  }
  if (session.phase !== "open" || age > minute || age < -5000 || !Number.isFinite(age) ||
    regularMarketSession(analysis.quote.lastTradeTime ?? 0).date !== session.date) {
    return unavailable("Timing needs an open regular session and a fresh same-day quote.");
  }
  if (plan.symbol !== analysis.symbol || plan.exchange !== analysis.exchange ||
    plan.segment !== (analysis.segment ?? "CASH") || plan.instrument?.brokerSymbol !== analysis.instrument?.brokerSymbol) {
    return unavailable("Timing history must match the selected instrument and timeframe.");
  }
  const step = intervals[analysis.interval] * minute;
  const entryAt = analysis.interval === "1day" ? nextSession(now)
    : session.opensAt + (Math.floor((now - session.opensAt) / step) + 1) * step;
  if (entryAt >= session.closesAt && analysis.interval !== "1day" ||
    plan.mode === "MIS" && entryAt >= intradayEntryCutoff(now)) {
    return unavailable("No next-candle entry before the regular entry cutoff.");
  }
  const expiryAt = analysis.instrument ? Date.parse(`${analysis.instrument.expiry}T15:30:00+05:30`) : Infinity;
  if (entryAt >= expiryAt || Number.isNaN(expiryAt)) return unavailable("The estimated entry is outside contract expiry.");
  if (history.error) return unavailable(history.error, entryAt);
  const matches = history.trades.filter(trade => trade.side === plan.decision && trade.reason === "TARGET");
  if (matches.some(trade => !trade.holdingMinutes || trade.holdingMinutes.some(value => !Number.isFinite(value) || value < 0) ||
    trade.holdingMinutes[0] > trade.holdingMinutes[1] || trade.holdingMinutes[1] > 5 * 375)) {
    return unavailable("Historical target timing contains invalid durations.", entryAt);
  }
  if (matches.length < 30) return unavailable(`Only ${matches.length} matching target hits; 30 required for an exit window.`, entryAt, matches.length);
  const exitFromAt = afterTradingMinutes(entryAt, quantile(matches.map(trade => trade.holdingMinutes[0]), 0.25));
  const exitThroughAt = afterTradingMinutes(entryAt, quantile(matches.map(trade => trade.holdingMinutes[1]), 0.75));
  if (exitThroughAt > expiryAt || plan.mode === "MIS" && exitThroughAt > intradayEntryCutoff(now)) {
    return unavailable("Historical target window extends beyond square-off or contract expiry.", entryAt, matches.length);
  }
  return { entryAt, exitFromAt, exitThroughAt, samples: matches.length, reason: null };
}
