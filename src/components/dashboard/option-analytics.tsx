"use client";

import { Button, Input } from "../ui/controls";

import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import { fnoInstrumentSchema } from "../../lib/broker/instrument-schemas";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import { optionUnderlyingSnapshotSchema } from "../../lib/broker/option-analytics-schemas";
import type { FeedSelection } from "../../lib/broker/live-schemas";
import type { AnalysisMode, MarketAnalysis } from "../../lib/market/types";
import { calculateOptionAnalytics } from "../../lib/market/option-analytics";
import type { OptionAnalyticsInput } from "../../lib/market/option-analytics";
import { calculateOptionVerdict } from "../../lib/market/option-verdict";
import { calculateTechnicalVerdict } from "../../lib/market/technical-verdict";
import { freshLivePrice, livePriceKey } from "../../lib/market/live-prices";
import { optionStrikeMoneyness } from "../../lib/market/option-guide";
import { useInstrumentPrices } from "./use-instrument-prices";
import { decimal, money } from "./format";
import { VerdictDuration } from "./verdict-duration";
import { verdictTimingContext } from "../../lib/market/verdict-duration";
import { TradeTiming } from "./trade-timing";
import type { PaperReferencePlan } from "./paper-order-form";
import { IndicatorPanel } from "./indicator-panel";

type Snapshot = z.infer<typeof optionUnderlyingSnapshotSchema>;
const precise = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 6 });
const asOf = (time: number | null | undefined) => time == null ? "unavailable"
  : new Date(time).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" });
const numeric = (value: string) => value.trim() ? Number(value) : NaN;

export function OptionAnalytics({ instrument, data, mode, onSessionExpired, paper = false, historyData, holdingEntryPrice, onReferencePlanChange, overview }: {
  instrument: FnoInstrument; data: MarketAnalysis | null; mode: AnalysisMode; onSessionExpired: () => void;
  paper?: boolean;
  historyData?: MarketAnalysis;
  holdingEntryPrice?: number;
  onReferencePlanChange?: (plan: PaperReferencePlan) => void;
  overview?: ReactNode;
}) {
  const titleId = useId();
  const Heading = paper ? "h4" : "h2";
  const Subheading = paper ? "h5" : "h3";
  const [now, setNow] = useState(() => Date.now());
  const [revision, setRevision] = useState(0);
  const [rate, setRate] = useState("6");
  const [dividend, setDividend] = useState("0");
  const [iv, setIv] = useState("");
  const [entry, setEntry] = useState("");
  const [lots, setLots] = useState("1");
  const [result, setResult] = useState<{ key: string; requestKey: string; data?: Snapshot; error?: string } | null>(null);
  const key = JSON.stringify([instrument.exchange, instrument.brokerSymbol]);
  const snapshotAt = data?.fetchedAt;
  const requestKey = JSON.stringify([key, snapshotAt, revision]);
  const current = result?.key === key ? result : null;
  const snapshot = current?.data;
  const selection: FeedSelection | null = snapshot
    ? { exchange: snapshot.underlying.exchange, symbol: snapshot.underlying.tradingSymbol, segment: "CASH" } : null;
  const live = useInstrumentPrices(selection ? [selection] : [], !!selection, onSessionExpired, 500);
  const tick = selection ? live.prices[livePriceKey(selection)] : undefined;
  const streamedSpot = freshLivePrice(tick, now) && tick.tradeTime >= (snapshot?.quote.lastTradeTime ?? 0) ? tick : null;
  const spot = streamedSpot?.price ?? snapshot?.quote.price;
  const spotTime = streamedSpot?.tradeTime ?? snapshot?.quote.lastTradeTime ?? null;
  const busy = !!snapshotAt && current?.requestKey !== requestKey && instrument.instrumentType !== "FUT";

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (instrument.instrumentType === "FUT" || !snapshotAt) return;
    const controller = new AbortController();
    async function load() {
      try {
        const query = new URLSearchParams({ symbol: instrument.tradingSymbol, exchange: instrument.exchange });
        const response = await fetch(`/api/kite/option-underlying?${query}`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Unable to load the option underlying.");
        const verified = optionUnderlyingSnapshotSchema.safeParse(body);
        if (!verified.success || JSON.stringify(verified.data.contract) !== JSON.stringify(fnoInstrumentSchema.parse(instrument))) {
          throw new Error("Underlying response does not match the selected contract metadata. Reselect the contract.");
        }
        if (!controller.signal.aborted) setResult({ key, requestKey, data: verified.data });
      } catch (error) {
        if (!controller.signal.aborted) setResult({
          key, requestKey,
          error: error instanceof Error ? error.message : "The verified underlying could not be loaded.",
        });
      }
    }
    void load();
    return () => controller.abort();
  }, [instrument, snapshotAt, key, requestKey, onSessionExpired]);

  let analytics: ReturnType<typeof calculateOptionAnalytics> | null = null;
  let modelInput: OptionAnalyticsInput | null = null;
  let unavailable: string | null = null;
  try {
    if (!data || data.segment !== "FNO" || data.symbol !== instrument.tradingSymbol || data.exchange !== instrument.exchange ||
      data.instrument?.brokerSymbol !== instrument.brokerSymbol) throw new Error("Waiting for the selected option quote.");
    if (!snapshot || spot === undefined) throw new Error("A verified underlying price is required. Load or retry the underlying feed.");
    modelInput = {
      instrument, now, premium: data.quote.price, premiumTime: data.quote.lastTradeTime,
      spot, spotTime, ratePercent: numeric(rate), dividendPercent: numeric(dividend),
      ivPercent: iv.trim() ? numeric(iv) : null, entryPremium: entry.trim() ? numeric(entry) : data.quote.price, lots: numeric(lots),
    };
    analytics = calculateOptionAnalytics(modelInput);
  } catch (error) {
    unavailable = error instanceof Error ? error.message : "Option analytics could not be calculated.";
  }
  const verdict = data?.symbol === instrument.tradingSymbol && data.exchange === instrument.exchange &&
    data.instrument?.brokerSymbol === instrument.brokerSymbol ? calculateOptionVerdict(data, mode, modelInput, now) : null;
  const technicalPlan = verdict && data ? calculateTechnicalVerdict(data, mode, now) : null;
  const balance = technicalPlan?.directionalBalance;
  const recommendedEntry = verdict?.decision === "BUY" ? technicalPlan?.entryPrice ?? null : null;
  const recommendedExit = verdict?.decision === "BUY" ? verdict.target : null;
  useEffect(() => {
    onReferencePlanChange?.({ entryPrice: recommendedEntry, exitPrice: recommendedExit });
  }, [onReferencePlanChange, recommendedEntry, recommendedExit]);
  if (instrument.instrumentType === "FUT") return <section className="panel p-4" aria-label="Option analytics">
    <h2 className="text-sm font-semibold">Option Greeks &amp; expiry POP</h2>
    <p className="mt-2 text-xs text-muted">Select a CE or PE option for Greeks, IV and long-option POP. These option metrics do not apply to a futures contract; its price-based indicators remain below.</p>
  </section>;
  const inputStyle = "mt-1 w-full min-w-0 rounded-lg border border-line bg-inset px-2 py-2 font-mono text-xs";
  const greeks = analytics ? [
    { name: "Delta", value: analytics.delta, note: "Premium change per +Rs1 spot; CE positive, PE negative." },
    { name: "Gamma", value: analytics.gamma, note: "Delta change per +Rs1 spot; not a directional vote." },
    { name: "Theta", value: analytics.theta, note: "Rs premium change as one calendar day passes." },
    { name: "Vega", value: analytics.vega, note: "Rs premium change per +1 percentage point IV." },
    { name: "Rho", value: analytics.rho, note: "Rs premium change per +1 percentage point interest rate." },
  ] : [];
  const daysToExpiry = (Date.parse(`${instrument.expiry}T15:30:00+05:30`) - now) / 86400_000;
  const priorityMetrics = [
    { label: "Time to expiry", value: Number.isFinite(daysToExpiry) ? daysToExpiry > 0 ? `${decimal(daysToExpiry)} days` : "Expired" : "--",
      note: `${instrument.expiry} at 15:30 IST. Calendar time; review before entry.` },
    { label: "Theta / calendar day", value: analytics ? precise(analytics.theta) : "--",
      note: "Premium change per day at unchanged spot and IV. Time decay can erode a bought option." },
    { label: "Model IV", value: analytics ? `${decimal(analytics.ivPercent)}%` : "--",
      note: iv.trim() ? "Your IV override, not broker IV. No universal ideal IV." : "Inferred from option and spot prices; not broker IV. No universal ideal IV." },
    { label: "Vega / 1pp IV", value: analytics ? precise(analytics.vega) : "--",
      note: "Premium change per +1 percentage point IV; falling IV can offset a favorable spot move." },
    { label: "Delta", value: analytics ? precise(analytics.delta) : "--",
      note: "Premium change per +Rs1 spot. Long CE is positive; long PE is negative. Not profit odds." },
    { label: "Gamma", value: analytics ? precise(analytics.gamma) : "--",
      note: "Delta change per +Rs1 spot; captures changing spot sensitivity, not a trade signal." },
    { label: "Time value / premium", value: analytics ? `${money(analytics.extrinsic)} / ${money(data?.quote.price)}` : "--",
      note: "Premium minus spot intrinsic value. Time value is exposed to decay and changing IV." },
    { label: "Theta / premium / day", value: analytics && data && data.quote.price > 0
      ? `${decimal(analytics.theta / data.quote.price * 100)}%` : "--",
      note: "Local calendar-day sensitivity as a share of current premium, not a forecast of tomorrow's loss." },
  ];
  const strategyLenses = [
    { label: "Trend & momentum", status: verdict?.checks.find(check => check.label === "Technical BUY")?.status ??
        (verdict?.exitOnly ? "PASS" : "UNAVAILABLE"),
      detail: verdict?.exitOnly ? "Bearish premium trend: exit owned options only, not option writing."
        : "Premium-candle EMA, VWAP, SuperTrend, RSI and MACD must agree. A rising PE premium can accompany falling spot." },
    ...(["decay", "iv", "favorable"] as const).map(id => {
      const scenario = verdict?.scenarios.find(item => item.id === id);
      const check = scenario && verdict?.checks.find(item => item.label === scenario.label);
      return {
        label: id === "decay" ? "Theta / time-decay resilience" : id === "iv" ? "IV / volatility-crush resilience" : "Delta / gamma target reach",
        status: check?.status ?? "UNAVAILABLE",
        detail: scenario ? `Modeled premium ${money(scenario.premium)} ${id === "favorable" ? `vs target ${money(verdict?.target)}` : `vs stop ${money(verdict?.stopLoss)}`}. ${check?.detail ?? "No confirmed technical BUY plan to assess."}`
          : id === "decay" ? "Reprice at unchanged spot and IV over the selected holding horizon."
            : id === "iv" ? "Reprice with unchanged spot, time decay and a 1 percentage-point fall in IV."
              : "Reprice a favorable hypothetical spot move; not a forecast or profit probability.",
      };
    }),
  ];
  const ProbabilityContainer = paper ? "details" : "div";
  const SignalContainer = paper ? "details" : "div";
  const PlanContainer = paper ? "details" : "div";
  const ModelContainer = paper || overview ? "details" : "div";
  return <section className={overview ? "min-w-0 space-y-4" : "panel min-w-0 p-4"} aria-labelledby={titleId}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      {!paper && <div>
        <Heading id={titleId} className="text-sm font-semibold">{paper ? "Paper verdict" : "Option verdict"}</Heading>
        <p className="mt-1 text-[11px] text-muted">{instrument.instrumentType} · long option · {mode}</p>
      </div>}
      {paper && <Heading id={titleId} className="text-[11px] text-muted">Option verdict</Heading>}
      <Button type="button" className="rounded-lg border border-line px-2 py-1 text-xs disabled:opacity-50" disabled={busy || !snapshotAt}
        onClick={() => { setRevision(value => value + 1); live.reconnect(); }}>{busy ? "Loading..." : paper ? "Refresh" : "Refresh underlying"}</Button>
    </div>
    {!paper && <p className="mt-3 break-words text-xs">{snapshot?.underlying.tradingSymbol ?? instrument.underlying} spot {money(spot)}
      <span className="text-muted"> · {asOf(spotTime)} IST · Premium {money(data?.quote.price)}</span></p>}
    {current?.error && <p role="alert" className="mt-2 break-words text-xs text-negative">Underlying snapshot: {current.error}</p>}
    {live.error && <div role="alert" className="mt-2 text-xs text-warning">{live.error} <Button type="button" className="underline" onClick={live.reconnect}>Reconnect underlying</Button></div>}
    <div className={overview ? "grid items-start gap-4 lg:grid-cols-2" : "contents"} aria-label="Selected option and verdict">
    {overview && <div className="min-w-0 lg:order-first">{overview}</div>}
    <div className={overview ? "panel order-first min-w-0 p-4" : "contents"}>
    {data && verdict ? <section className={overview ? "rounded-xl border border-line p-3" : "mt-3 rounded-xl border border-line p-3"} aria-label="Option-aware verdict">
      <div className="grid grid-cols-2 gap-3">
        <div>{!paper && <p className="text-[11px] text-muted">Option-aware · {mode}</p>}
          <Subheading className={`mt-1 break-words text-3xl font-semibold tracking-tight ${verdict.decision === "BUY" ? "text-positive" : verdict.exitOnly ? "text-negative" : "text-warning"}`}>
            {verdict.exitOnly ? "SELL / EXIT ONLY" : verdict.decision === "BUY" ? "BUY CANDIDATE" : "HOLD"}
          </Subheading></div>
        {!paper && <div className="text-right"><p className="text-[11px] text-muted">Technical signal</p><p className="mt-1 font-semibold">{verdict.technicalDecision}</p></div>}
      </div>
      <PlanContainer className={paper ? "mt-2 text-[11px]" : "contents"}>
      {paper && <summary className="cursor-pointer">Entry {money(verdict.decision === "BUY" ? technicalPlan?.entryPrice : null)} · Exit {money(verdict.decision === "BUY" ? verdict.target : null)}</summary>}
      {technicalPlan && <TradeTiming data={data} historyData={historyData} now={now} compact={paper || !!overview}
        plan={verdict.decision === "BUY" ? technicalPlan : { ...technicalPlan, entryPrice: null, stopLoss: null, targetPrices: [] }}
        entryAllowed={verdict.decision === "BUY"} holdingEntryPrice={holdingEntryPrice}
        exitNow={holdingEntryPrice !== undefined && verdict.exitOnly} />}
      </PlanContainer>
      {(!verdict.dataReady || overview) && <p role="status" className="mt-2 break-words text-xs text-warning">{paper ? "HOLD · required data/model unavailable." : verdict.summary}</p>}
      <SignalContainer className={paper ? "mt-2 text-xs" : "contents"}>
      {paper && <summary className="cursor-pointer">Signal details</summary>}
      {balance && <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold" aria-label="Option directional balance">
        <span className="text-positive">Bullish {decimal(balance.bullishPercent)}%</span>
        <span className="text-negative">Bearish {decimal(balance.bearishPercent)}%</span>
        <span className="text-muted">Neutral {decimal(balance.neutralPercent)}%</span>
        {balance.unavailablePercent > 0 && <span className="text-warning">Unavailable {decimal(balance.unavailablePercent)}%</span>}
        <span className="w-full text-[10px] font-normal text-muted">Indicator balance, not win odds.</span>
      </div>}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer">Why this option-aware verdict?</summary>
        <VerdictDuration kind="option" context={verdictTimingContext(data, mode)} decision={verdict.dataReady ? verdict.decision : null} />
        {verdict.horizonAt !== null && <p className="mt-2 text-[11px] text-muted">Model horizon through {new Date(verdict.horizonAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST, capped at expiry.</p>}
        <p className="mt-2">{verdict.summary}</p>
        <ul className="mt-2 space-y-2">{verdict.checks.map(check => <li key={check.label}>
          <p className={check.status === "PASS" ? "text-positive" : "text-warning"}>{check.status} · {check.label}</p>
          <p className="mt-1 text-[11px] text-muted">{check.detail}</p>
        </li>)}</ul>
        {verdict.scenarios.length > 0 && <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-[11px]" aria-label="Option-aware holding-period scenarios">
          <thead><tr><th className="p-1">Scenario</th><th className="p-1">Spot</th><th className="p-1">Premium / unit</th></tr></thead>
          <tbody>{verdict.scenarios.map(scenario => <tr key={scenario.id} className="border-t border-line">
            <th scope="row" className="p-1 font-normal">{scenario.label}</th><td className="p-1 font-mono">{money(scenario.spot)}</td><td className="p-1 font-mono">{money(scenario.premium)}</td>
          </tr>)}</tbody>
        </table></div>}
        <p className="mt-2 text-[11px] text-muted">Full BSM repricing incorporates delta/gamma, theta, vega and rho, rather than directional votes from individual Greeks. Spot scenarios use spot × exp(±IV × sqrt(calendar horizon / 365)); they are hypothetical moves, not forecasts or calibrated win probabilities. Each IV/rate stress includes time decay and is tested separately, not as a combined shock. The adverse-spot row shows stop exposure but does not veto a planned stop.</p>
        <p className="mt-2 text-[11px] text-muted">BUY requires technical BUY, a market-consistent model, favorable-spot premium reaching target 1 and unchanged-spot/time, IV-down and adverse-rate premiums staying above the existing stop. MIS new-entry guidance ends at 15:20 IST. NRML uses 24 hours, not the entire expiry lifetime. All scenario prices and levels are gross of costs.</p>
        <p className="mt-2 text-[11px] text-muted">Live LTP and model assumptions drive this advisory verdict; edited entry cost/lots do not. It does not change technical rules, paper-order permissions or existing-position exits.</p>
      </details>
      </SignalContainer>
    </section> : <p role="status" className="text-sm text-warning">Waiting for the selected option quote. No verdict is available.</p>}
    </div>
    </div>
    <div className={overview ? "grid items-start gap-4 xl:grid-cols-2" : "contents"} aria-label="Options risk and indicator evidence">
    {!paper && <section className={overview ? "panel p-4" : "mt-3 rounded-xl border border-line p-3"} aria-label="Priority option-risk metrics">
      <Subheading className="text-sm font-semibold">Greeks, IV &amp; strategy lenses</Subheading>
      <p className="mt-1 text-[11px] text-muted">Review expiry and decay, then IV sensitivity and spot exposure. Display order is not a signal weighting. All values are for a long option, per unit, using the model assumptions below.</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {priorityMetrics.map((metric, index) => <article key={metric.label} className="min-w-0 rounded-lg border border-line bg-inset p-2">
          <p className="text-[10px] font-semibold text-accent">Priority {index + 1}</p>
          <h4 className="mt-1 text-[11px] text-muted">{metric.label}</h4>
          <p className="mt-1 break-words font-mono text-base font-semibold">{metric.value}</p>
          <p className="mt-1 text-[10px] text-muted">{metric.note}</p>
        </article>)}
      </div>
      {!analytics && <p role="status" className="mt-2 text-xs text-warning">Model metrics unavailable: {current?.error ?? unavailable ?? "Waiting for verified prices."} Expiry is from the listed contract, not a price estimate.</p>}
      {Number.isFinite(daysToExpiry) && daysToExpiry > 0 && daysToExpiry <= 1 &&
        <p className="mt-2 text-[11px] text-warning">Less than one calendar day to expiry. Review time decay, changing delta and exit liquidity; a stop does not guarantee its fill price.</p>}
      <p className="mt-2 text-[11px] text-muted">IV and Greeks are estimates, not broker values or BUY/SELL instructions. Rho and the full scenario checks remain in the detailed model below.</p>
      <div className="mt-3 border-t border-line pt-3" aria-label="Option strategy explanations">
        <p className="text-[11px] text-muted">Strategy lenses explain the existing option-aware checks, not independent recommendations or multi-leg strategies.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">{strategyLenses.map(lens => <article key={lens.label} className="rounded-lg border border-line p-2">
          <h4 className="text-xs font-semibold">{lens.label}</h4>
          <p className={`mt-1 text-[10px] font-semibold ${lens.status === "PASS" ? "text-positive" : "text-warning"}`}>{lens.status}</p>
          <p className="mt-1 text-[11px] text-muted">{lens.detail}</p>
        </article>)}</div>
        <p className="mt-2 text-[10px] text-muted">No IV rank/percentile or volatility edge is claimed without comparable historical IV.
          High IV alone is not a SELL signal. Scenarios are gross of costs, hypothetical and unbacktested.</p>
      </div>
    </section>}
    {overview && data && <IndicatorPanel data={data} mode={mode} referencePrice={data.quote.price} />}
    </div>
    <ModelContainer className={paper ? "mt-2 text-xs" : overview ? "workspace-details" : "contents"}>
    {(paper || overview) && <summary className="cursor-pointer">Probability, scenarios &amp; model assumptions</summary>}
    <ProbabilityContainer className={paper ? "mt-2 text-xs" : "contents"}>
    {paper && <summary className="cursor-pointer">Expiry profit probability</summary>}
    <section className="mt-3 rounded-xl border border-line p-3" aria-label="Expiry profit probability">
      <Subheading className="text-sm font-semibold">Expiry profit probability</Subheading>
      {analytics ? <>
        <dl className="mt-3 grid grid-cols-2 gap-3">
          <div><dt className="text-[11px] text-muted">Gross profit</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold text-positive">{decimal(analytics.pop * 100)}%</dd></div>
          <div><dt className="text-[11px] text-muted">No gross profit</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold text-negative">{decimal((1 - analytics.pop) * 100)}%</dd></div>
        </dl>
        <p className="mt-2 text-[11px] text-warning">Risk-neutral model estimate, not real-world win odds. Before all costs.</p>
        <p className="mt-2 text-xs">Gross breakeven: {money(analytics.breakeven)}</p>
        <details className="mt-3 text-xs"><summary className="cursor-pointer text-muted">Entry &amp; probability assumptions</summary>
          <p className="mt-2">Hypothetical long {instrument.instrumentType} through {instrument.expiry} at 15:30 IST ({decimal(analytics.days)} calendar days).
            {" "}Entry / unit: {money(entry.trim() ? numeric(entry) : data?.quote.price)} · {entry.trim() ? "manual entry" : "current LTP"}.</p>
          <p className="mt-2">{analytics.breakeven === null ? "No positive underlying expiry price produces gross profit at this entry."
            : `Gross profit requires underlying spot ${instrument.instrumentType === "CE" ? "above" : "below"} ${money(analytics.breakeven)} at expiry.`}</p>
          <p className="mt-2 text-muted">No gross profit includes loss or breakeven, not necessarily the entire premium. These are not validated win odds, directional percentages or intraday target probabilities.{iv.trim() && " Uses your IV override."}</p>
        </details>
      </> : <p role="status" className="mt-2 text-xs text-warning">Unavailable: {unavailable ?? "Waiting for verified option and underlying prices."}</p>}
      <p className="mt-2 text-[11px] text-muted">Probability does not override the entry verdict.</p>
    </section>
    </ProbabilityContainer>
    <details className="workspace-details mt-3"><summary>Model inputs, Greeks &amp; scenarios</summary>
    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
      <label className="min-w-0 text-[11px] text-muted">Annual rate (%)<Input className={inputStyle} type="number" step="0.1" min="-20" max="50" value={rate} onChange={event => setRate(event.target.value)} /></label>
      <label className="min-w-0 text-[11px] text-muted">Dividend yield (%)<Input className={inputStyle} type="number" step="0.1" min="0" max="50" value={dividend} onChange={event => setDividend(event.target.value)} /></label>
      <label className="min-w-0 text-[11px] text-muted">IV override (%)<Input className={inputStyle} type="number" step="0.1" min="0.01" max="500" placeholder="Auto from prices" value={iv} onChange={event => setIv(event.target.value)} /></label>
      <label className="min-w-0 text-[11px] text-muted">Entry premium / unit<Input className={inputStyle} type="number" step="any" min="0" placeholder={data ? decimal(data.quote.price) : "Auto LTP"} value={entry} onChange={event => setEntry(event.target.value)} /></label>
      <label className="min-w-0 text-[11px] text-muted">Hypothetical lots<Input className={inputStyle} type="number" step="1" min="1" max="100000" value={lots} onChange={event => setLots(event.target.value)} /></label>
    </div>
    <p className="mt-2 text-[11px] text-muted">6% rate and 0% dividend are illustrative defaults, not current RBI/broker data. Edit to match your assumptions. Blank IV solves from prices; blank entry follows current premium. Lots here do not change the paper ticket.</p>
    {unavailable && <p role="status" className="mt-3 rounded-lg border border-warning/25 p-3 text-xs text-warning">Analytics unavailable: {unavailable}</p>}
    {analytics && <>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {[
          ["Model IV", `${decimal(analytics.ivPercent)}%`, iv.trim() ? "User IV assumption, not broker IV" : "Price-implied BSM estimate; not broker IV"],
          ["Gross expiry breakeven", money(analytics.breakeven), analytics.breakeven === null ? "No positive-spot profitable expiry" : "Entry premium only; excludes all charges"],
          ["Time to expiry", `${decimal(analytics.days)} days`, `${instrument.expiry} at 15:30 IST; calendar ACT/365`],
          ["Intrinsic / time value", `${money(analytics.intrinsic)} / ${money(analytics.extrinsic)}`, `${optionStrikeMoneyness(instrument.instrumentType, instrument.strikePrice!, spot!)} at current spot; per unit`],
          ["Probability of ITM", `${decimal(analytics.itmProbability * 100)}%`, "Finishing ITM is not necessarily profitable"],
          ["Model 68% terminal range", `${money(analytics.terminalRange[0])} - ${money(analytics.terminalRange[1])}`, "Risk-neutral lognormal range; not a price target"],
          ["Maximum premium loss", money(analytics.maxLoss), `${analytics.units} units; excludes charges and settlement liabilities`],
        ].map(([label, value, note]) => <article key={label} className="min-w-0 rounded-lg border border-line bg-inset p-2">
          <h3 className="text-[11px] text-muted">{label}</h3><p className="mt-1 break-words font-mono text-sm font-semibold">{value}</p>
          <p className="mt-1 text-[10px] text-muted">{note}</p>
        </article>)}
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-xs" aria-label="Long option Greeks">
          <thead className="text-muted"><tr><th className="p-2">Greek</th><th className="p-2">Per unit</th><th className="p-2">{analytics.units} units</th></tr></thead>
          <tbody>{greeks.map(item => <tr key={item.name} className="border-t border-line">
            <th scope="row" className="p-2 font-medium">{item.name}<span className="mt-1 block max-w-48 text-[10px] font-normal text-muted">{item.note}</span></th>
            <td className="p-2 font-mono">{precise(item.value)}</td><td className="p-2 font-mono">{precise(item.value * analytics.units)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {analytics.extrinsic < 0 && <p className="mt-2 text-xs text-warning">Premium is below spot intrinsic value. Carry/dividends, stale or inconsistent prices can affect this; review inputs before interpreting the model.</p>}
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-muted">Expiry scenarios &amp; interpretation</summary>
        <ul className="mt-2 space-y-1">{analytics.scenarios.map(item => <li key={item.move} className="flex flex-wrap justify-between gap-1">
          <span>Spot {item.move > 0 ? "+" : ""}{Math.round(item.move * 100)}%: {money(item.terminalSpot)}</span>
          <span className={item.grossPnl >= 0 ? "text-positive" : "text-negative"}>Gross P&amp;L {money(item.grossPnl)}</span>
        </li>)}</ul>
        <p className="mt-2 text-muted">A CE generally benefits from rising spot; a PE from falling spot. Positive gamma can accelerate the move; theta can erode premium even when direction is right. Vega and rho measure sensitivity, not BUY/SELL instructions. Selling an owned option closes exposure; this is not an option-writing POP or an existing-position P&amp;L calculator.</p>
      </details>
    </>}
    </details>
    <details className="mt-2 text-[11px] leading-relaxed text-muted">
      <summary className="cursor-pointer">Model, live inputs &amp; limitations</summary>
      <p className="mt-2 text-warning">POP and breakeven are gross, before brokerage, taxes, slippage, financing or settlement costs. Net-of-cost POP is not calculated; Greeks alone never mean BUY or SELL.</p>
      <p className="mt-2">European Black-Scholes-Merton with continuous rate/dividend yield, constant IV and lognormal spot. Theta is per calendar day; vega/rho per +1 percentage point. All sensitivities are for a long option, holding other inputs fixed. Greeks are estimates, not broker values. POP integrates expiry payoff beyond the entry-premium breakeven under the risk-neutral model, not delta or the historical technical win rate.</p>
      <p className="mt-2">IV is solved from the current premium/spot within 0.01%-500% unless overridden. Broker IV remains raw in the indicator snapshot because its unit convention is unverified. Underlying symbols are verified against the catalog, including stock options and known index aliases; no futures price is substituted for spot. Prices must be from today, within 60 seconds and at most 30 seconds apart. Missing/stale/unidentifiable data shows unavailable, not zero.</p>
      <p className="mt-2">Streaming premium/spot and the one-second clock recalculate locally, with no API/LLM call per tick. Underlying snapshots refresh with the option snapshot or the button; OI, volume, raw broker IV and candle indicators remain snapshots. No volatility smile, jumps, discrete dividends, expiry-day exercise/settlement taxes or delivery funding is modeled. Greeks near expiry can change sharply; actual net P&amp;L belongs in paper history.</p>
    </details>
    </ModelContainer>
  </section>;
}
