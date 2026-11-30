"use client";

import { useMemo } from "react";
import { backtestTechnicalRules } from "../../lib/market/backtest";
import { calculateTradeTiming } from "../../lib/market/trade-timing";
import type { TechnicalVerdict } from "../../lib/market/technical-verdict";
import type { MarketAnalysis } from "../../lib/market/types";
import { money } from "./format";
import { regularMarketSession } from "../../lib/market/market-session";

const at = (time: number) => new Date(time).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
});

export function TradeTiming({ data, historyData = data, plan, entryAllowed, now, holdingEntryPrice, exitNow = false, compact = false }: {
  data: MarketAnalysis; historyData?: MarketAnalysis; plan: TechnicalVerdict;
  entryAllowed: boolean; now: number; holdingEntryPrice?: number; exitNow?: boolean;
  compact?: boolean;
}) {
  const history = useMemo(() => backtestTechnicalRules(historyData, plan.mode, Date.parse(historyData.fetchedAt ?? "")),
    [historyData, plan.mode]);
  const timing = calculateTradeTiming(data, plan, history, entryAllowed, now);
  const quoteTime = data.quote.lastTradeTime;
  const session = regularMarketSession(now);
  const freshExit = exitNow && quoteTime !== null && session.phase === "open" &&
    regularMarketSession(quoteTime).date === session.date && now - quoteTime >= -5000 && now - quoteTime <= 60_000;
  const fields = compact ? [
    ["Entry", money(plan.entryPrice)],
    ["Exit / stop", `${money(plan.targetPrices[0])} / ${money(plan.stopLoss)}`],
    ["Entry time (est.)", timing.entryAt === null ? "Not estimated" : at(timing.entryAt)],
    ["Exit time (est.)", timing.exitFromAt === null || timing.exitThroughAt === null ? "Not estimated"
      : `${at(timing.exitFromAt)} – ${at(timing.exitThroughAt)}`],
  ] : [
    [holdingEntryPrice === undefined ? "Entry price" : "Average entry", money(holdingEntryPrice ?? plan.entryPrice)],
    [holdingEntryPrice === undefined ? "Entry time (est.)" : "Purchase time", holdingEntryPrice !== undefined ? "Not supplied"
      : timing.entryAt === null ? "Not estimated" : at(timing.entryAt)],
    [freshExit ? "Exit reference" : "Exit target", money(freshExit ? data.quote.price : plan.targetPrices[0])],
    ["Exit time (est.)", freshExit ? "Now · fresh quote" : timing.exitFromAt === null || timing.exitThroughAt === null
      ? "Not estimated" : `${at(timing.exitFromAt)} – ${at(timing.exitThroughAt)}`],
    ["Stop-loss", money(plan.stopLoss)],
    ["Target 2", money(plan.targetPrices[1])],
  ];
  const TimingContainer = compact ? "details" : "div";
  return <section className="my-3 rounded-xl border border-line bg-inset p-3" aria-label="Entry and exit plan">
    <dl className={compact ? "grid grid-cols-2 gap-2" : "grid grid-cols-2 gap-3 sm:grid-cols-3"}>
      {fields.filter((_, index) => !compact || index < 2).map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="text-[10px] text-muted">{label}</dt><dd className="mt-1 break-words font-mono text-sm font-semibold">{value}</dd>
      </div>)}
    </dl>
    {!compact && timing.reason && !freshExit && <p role="status" className="mt-2 text-[11px] text-warning">{timing.reason}</p>}
    <p className="mt-2 text-[10px] text-muted">{compact ? "IST estimates · conditional, not guaranteed." : freshExit ? "Exit guidance, not an order."
      : "Conditional next-candle entry; historical target window, not a guarantee. Stops may exit earlier."}{!compact && " IST."}</p>
    <TimingContainer className={compact ? "mt-1 text-[10px] text-muted" : "contents"}>
    {compact && <summary className="cursor-pointer">Entry / exit times &amp; assumptions</summary>}
    {compact && <dl className="mt-2 grid grid-cols-2 gap-2">{fields.slice(2).map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd className="mt-1 font-mono">{value}</dd></div>)}</dl>}
    <details className="mt-2 text-[10px] text-muted"><summary className="cursor-pointer">Timing assumptions{timing.samples > 0 ? ` · ${timing.samples} target hits` : ""}</summary>
      {compact && timing.reason && <p className="mt-2 text-warning">{timing.reason}</p>}
      <p className="mt-2">Exit bounds use the historical 25th–75th percentile of target-hit trading durations for this instrument, side, mode and timeframe. Intrabar touch time is unknown. Stop-outs and time exits are excluded; this is conditional on reaching the target, not a win probability. Entry assumes the setup remains valid at the next candle open. Regular weekday sessions only; holidays and special sessions are not modelled. Prices and fill times are not guaranteed.</p>
    </details>
    </TimingContainer>
  </section>;
}
