"use client";

import { useEffect, useMemo, useState } from "react";
import { marketAnalysisSchema } from "../../lib/broker/market-schemas";
import { applyLiveTick } from "../../lib/broker/live-schemas";
import type { LiveTick } from "../../lib/broker/live-schemas";
import type { FeedSelection } from "../../lib/broker/live-schemas";
import type { AnalysisMode, MarketAnalysis } from "../../lib/market/types";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import { buildFifteenMinuteHistory } from "../../lib/market/fifteen-minute-outlook";
import { paperSegment } from "../../lib/market/paper-instruments";
import type { PaperReferencePlan, PaperSelection } from "./paper-order-form";
import { TechnicalVerdict } from "./technical-verdict";
import { OptionAnalytics } from "./option-analytics";

export function InstrumentVerdict({ selection, mode, tick, enabled, onSessionExpired, paper = false, holdingEntryPrice, onReferencePlanChange }: {
  selection: FeedSelection & { instrument?: FnoInstrument }; mode: AnalysisMode;
  tick?: LiveTick; enabled: boolean; onSessionExpired: () => void; paper?: boolean; holdingEntryPrice?: number;
  onReferencePlanChange?: (plan: PaperReferencePlan) => void;
}) {
  const [revision, setRevision] = useState(0);
  const segment = selection.segment;
  const interval = mode === "CNC" ? "1day" : "15minute";
  const key = JSON.stringify([selection.symbol, selection.exchange, segment, interval, selection.instrument?.brokerSymbol, revision]);
  const [result, setResult] = useState<{ key: string; data?: MarketAnalysis; error?: string } | null>(null);
  const current = result?.key === key ? result : null;
  const snapshot = current?.data ?? null;
  const data = useMemo(() => snapshot && tick ? applyLiveTick(snapshot, tick) : snapshot, [snapshot, tick]);
  const history = useMemo(() => snapshot?.interval === "15minute" ? buildFifteenMinuteHistory(snapshot) : null, [snapshot]);
  const symbol = selection.symbol;
  const exchange = selection.exchange;
  const contractKey = selection.instrument?.brokerSymbol;
  useEffect(() => {
    if (!enabled || !symbol) return;
    const controller = new AbortController();
    async function load() {
      try {
        const query = new URLSearchParams({ symbol, exchange, segment, interval });
        const response = await fetch(`/api/kite/analysis?${query}`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Advice could not load. Refresh the verdict.");
        const verified = marketAnalysisSchema.parse(body);
        if (verified.symbol !== symbol || verified.exchange !== exchange || verified.segment !== segment ||
          verified.interval !== interval || segment === "FNO" && (!verified.instrument ||
            contractKey !== undefined && verified.instrument.brokerSymbol !== contractKey)) {
          throw new Error("Advice did not match the selected instrument. Reselect it.");
        }
        if (!controller.signal.aborted) setResult({ key, data: verified });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Advice failed. Refresh the verdict." });
      }
    }
    void load();
    return () => controller.abort();
  }, [enabled, symbol, exchange, segment, interval, contractKey, key, onSessionExpired]);
  useEffect(() => {
    if (!data || !enabled || current?.error) onReferencePlanChange?.({ entryPrice: null, exitPrice: null });
  }, [data, enabled, current?.error, onReferencePlanChange]);
  const technicalSummary = data && <TechnicalVerdict data={data} mode={mode} paper={paper} compact historyData={snapshot ?? undefined}
    holdingEntryPrice={holdingEntryPrice} onReferencePlanChange={onReferencePlanChange}
    forecastData={snapshot?.interval === "15minute" ? snapshot : null} forecastHistory={history}
    forecastLoading={false} onSessionExpired={onSessionExpired} />;
  if (!enabled || !symbol) return null;
  return <section className="mb-3 space-y-2" aria-label={paper ? "Paper trading verdict" : "Holding verdict"}>
    <div className="flex items-center justify-between gap-3">
      <span className="text-[10px] text-muted">{paper ? "Verdict" : "Technical entry/exit guidance"}</span>
      <button type="button" className="text-xs text-accent underline" onClick={() => setRevision(value => value + 1)}>Refresh verdict</button>
    </div>
    {current?.error ? <p role="alert" className="text-xs text-negative">{current.error}</p>
      : !data ? <p role="status" className="text-xs text-muted">Loading advice...</p>
        : <>
          {data.instrument && data.instrument.instrumentType !== "FUT"
            ? <OptionAnalytics instrument={data.instrument} data={data} historyData={snapshot ?? undefined} mode={mode} paper={paper}
              holdingEntryPrice={holdingEntryPrice} onSessionExpired={onSessionExpired} onReferencePlanChange={onReferencePlanChange} />
            : technicalSummary}
        </>}
  </section>;
}

export function PaperVerdict({ selection, ...props }: {
  selection: PaperSelection; tick?: LiveTick; enabled: boolean; onSessionExpired: () => void;
  onReferencePlanChange?: (plan: PaperReferencePlan) => void;
}) {
  const segment = paperSegment(selection);
  if (segment === "FNO" && !selection.instrument) return props.enabled
    ? <p role="status" className="mb-3 text-xs text-warning">Select a verified contract for its verdict.</p> : null;
  return <InstrumentVerdict {...props} selection={{ ...selection, segment }} mode={selection.product} paper />;
}
