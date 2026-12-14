"use client";

import { useEffect, useId, useState } from "react";
import { calculateTechnicalVerdict } from "../../lib/market/technical-verdict";
import type { AnalysisMode, MarketAnalysis } from "../../lib/market/types";
import { decimal, money } from "./format";
import { OrderReview } from "./order-review";
import { ShortTermPriceScenarios } from "./short-term-price-scenarios";
import { TradeCalculator } from "./trade-calculator";
import { EntryTiming } from "./entry-timing";
import { calculateEntryTiming } from "../../lib/market/entry-timing";
import { FifteenMinuteOutlook } from "./fifteen-minute-outlook";
import type { FifteenMinuteHistory } from "../../lib/market/fifteen-minute-outlook";
import { VerdictDuration } from "./verdict-duration";
import { verdictTimingContext } from "../../lib/market/verdict-duration";
import { TradeTiming } from "./trade-timing";
import type { PaperReferencePlan } from "./paper-order-form";

export function TechnicalVerdict({ data, mode, forecastData, forecastHistory, forecastLoading, forecastError, onSessionExpired, paper = false,
  compact = false, historyData, holdingEntryPrice, onReferencePlanChange, showPriceScenarios = true }: {
  data: MarketAnalysis; mode: AnalysisMode; onSessionExpired: () => void;
  forecastData: MarketAnalysis | null; forecastLoading: boolean; forecastError?: string;
  forecastHistory: FifteenMinuteHistory | null;
  paper?: boolean;
  compact?: boolean;
  historyData?: MarketAnalysis;
  holdingEntryPrice?: number;
  onReferencePlanChange?: (plan: PaperReferencePlan) => void;
  showPriceScenarios?: boolean;
}) {
  const titleId = useId();
  const Heading = holdingEntryPrice !== undefined ? "h5" : paper ? "h4" : "h2";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const verdict = calculateTechnicalVerdict(data, mode, now);
  const bullish = verdict.directionalSignals.filter((item) => item.signal === "BULLISH").length;
  const bearish = verdict.directionalSignals.filter((item) => item.signal === "BEARISH").length;
  const balance = verdict.directionalBalance;
  const timing = (data.segment ?? "CASH") === "CASH" ? calculateEntryTiming(data, verdict, now) : null;
  const action = verdict.exitOnly ? "EXIT / AVOID" : timing?.status === "WAIT" && verdict.decision !== "HOLD" ? "WAIT" : verdict.decision;
  const tone = action === "BUY" ? "text-positive" : action === "SELL" ? "text-negative" : "text-warning";
  const recommendedEntry = verdict.entryPrice;
  const recommendedExit = verdict.targetPrices[0] ?? null;
  useEffect(() => {
    onReferencePlanChange?.({ entryPrice: recommendedEntry, exitPrice: recommendedExit });
  }, [onReferencePlanChange, recommendedEntry, recommendedExit]);
  if (paper) return <section className="panel p-2" aria-labelledby={titleId}>
    <div className="flex items-center justify-between gap-2"><Heading id={titleId} className={`text-xl font-semibold ${tone}`}>{action}</Heading>
      <span className="text-[10px] text-muted">Advisory · {mode}</span></div>
    <details className="mt-2 text-[11px]"><summary className="cursor-pointer">Entry {money(verdict.entryPrice)} · Exit {money(verdict.targetPrices[0])}</summary>
      <TradeTiming data={data} historyData={historyData} plan={verdict} now={now}
        entryAllowed={action === "BUY" || action === "SELL"} compact />
    </details>
    {(!verdict.dataReady || verdict.exitOnly || action === "WAIT") && <p role="status" className="text-[11px] text-warning">
      {verdict.exitOnly ? "Exit owned units only; no new short." : action === "WAIT" ? "Entry timing not cleared." : verdict.reasons[0] ?? verdict.summary}
    </p>}
    <details className="mt-2 text-[11px]"><summary className="cursor-pointer">Signal details</summary>
      <p className="mt-2">{verdict.summary}</p>
      <p className="mt-1">Bullish {decimal(balance.bullishPercent)}% · Bearish {decimal(balance.bearishPercent)}% · Neutral {decimal(balance.neutralPercent)}%
        {balance.unavailablePercent > 0 && ` · Unavailable ${decimal(balance.unavailablePercent)}%`}</p>
      <p className="text-muted">Indicator balance, not win odds.</p>
      <ul className="mt-2 space-y-1">{verdict.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </details>
  </section>;
  return <section className="panel p-4" aria-labelledby={titleId}>
    <div className="flex items-start justify-between gap-3">
      <div>
        <p className="eyebrow">{holdingEntryPrice !== undefined ? "Holding signal" : paper ? "Paper trade verdict" : "Technical verdict"}</p>
        <Heading id={titleId} className={`mt-1 text-3xl font-semibold tracking-tight ${tone}`}>{action}</Heading>
      </div>
      <div className="text-right text-[11px] text-muted">
        <p>{mode} · {data.interval}</p>
        {action !== verdict.decision && <p className="mt-1">Signal: <span className="font-semibold text-foreground">{verdict.decision}</span></p>}
      </div>
    </div>
    <TradeTiming data={data} historyData={historyData} plan={verdict} now={now}
      entryAllowed={action === "BUY" || action === "SELL"} holdingEntryPrice={holdingEntryPrice}
      exitNow={holdingEntryPrice !== undefined && verdict.exitOnly} />
    {(verdict.exitOnly || action === "WAIT" || !verdict.dataReady) && <p role="status" className="mt-3 text-xs text-warning">{verdict.exitOnly
      ? "Bearish setup: exit an existing long or avoid entry. Do not open a new short."
      : action === "WAIT" && verdict.decision !== "HOLD"
        ? "The rule signal has a reference plan, but entry timing is not cleared."
        : verdict.reasons[0] ?? verdict.summary}</p>}
    <div className="mt-4">
      <div className="mb-3" aria-label="Directional bias and signal percentages">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold">
          <span className="text-positive">Bullish {decimal(balance.bullishPercent)}%</span>
          <span className="text-negative">Bearish {decimal(balance.bearishPercent)}%</span>
          <span className="text-muted">Neutral {decimal(balance.neutralPercent)}%</span>
          {balance.unavailablePercent > 0 && <span className="text-warning">Unavailable {decimal(balance.unavailablePercent)}%</span>}
        </div>
        <p className="mt-1 text-[10px] text-muted">Indicator balance · not win odds</p>
      </div>
      {!compact && <>
      <details className="text-xs">
      <summary className="cursor-pointer font-medium">Indicator agreement</summary>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold">Signal agreement</h3>
        <p className="text-[10px] text-muted">Bullish {bullish}/{verdict.directionalSignals.length} · Bearish {bearish}/{verdict.directionalSignals.length}</p>
      </div>
      <ul className="grid gap-1.5 sm:grid-cols-2">
        {verdict.directionalSignals.map((item) => <li key={item.indicator} className="decision-signal">
          <span>{item.indicator === "EMA20/EMA50" ? "EMA trend" : item.indicator === "SUPERTREND" ? "SuperTrend" : item.indicator}</span>
          <span className={`text-[10px] font-semibold ${item.signal === "BULLISH" ? "text-positive" : item.signal === "BEARISH" ? "text-negative" : "text-warning"}`}>{item.signal}</span>
        </li>)}
      </ul>
      <p className={`mt-2 text-[11px] ${verdict.dataReady ? "text-muted" : "text-warning"}`}>{verdict.dataReady
        ? "Data checks passed. All directional rules must agree."
        : verdict.reasons[0] ?? "Data checks failed. Refresh market data."}</p>
      </details>
      </>}
    </div>
    {holdingEntryPrice === undefined && <details className="workspace-details mt-3"><summary>Decision details</summary>
    <FifteenMinuteOutlook analysis={forecastData} history={forecastHistory} compact
      plan={data.interval === "15minute" ? verdict : null} now={now} loading={forecastLoading} error={forecastError} />
    {timing && <details className="workspace-details mt-3">
      <summary>Entry timing checks</summary><EntryTiming timing={timing} now={now} />
    </details>}
    <details className="mt-3 text-xs" aria-label="Decision checks">
      <summary className="cursor-pointer font-medium">Why this decision? · {verdict.reasons.length} checks</summary>
      <VerdictDuration kind="technical" context={verdictTimingContext(data, mode)} decision={verdict.dataReady ? verdict.decision : null} />
      <p className="mt-2 text-xs">{verdict.summary}</p>
      <p className={`mt-2 text-xs ${verdict.dataReady ? "text-positive" : "text-warning"}`}>{verdict.dataReady
        ? "Data quality and freshness checks passed." : "Data quality or freshness checks failed; signal agreement cannot override them."}</p>
      <p className="mt-2 text-xs text-muted">Bullish {bullish}/{verdict.directionalSignals.length} · Bearish {bearish}/{verdict.directionalSignals.length}. All checks must agree; these counts are not a profit probability. ATR sizes risk and is not a directional vote.</p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted">{verdict.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    </details>
    {showPriceScenarios && <ShortTermPriceScenarios data={forecastData} loading={forecastLoading} error={forecastError} collapsed />}
    </details>}
    {!paper && holdingEntryPrice === undefined && <details className="workspace-details mt-3">
    <summary>Review order &amp; position size</summary>
    <OrderReview key={`${data.fetchedAt}:${mode}`} recommendation={verdict} onSessionExpired={onSessionExpired} />
    <TradeCalculator result={verdict} source="TECHNICAL" />
    </details>}
  </section>;
}
