"use client";

import { useEffect, useMemo, useState } from "react";
import { marketAnalysisSchema } from "../../lib/upstox/market-schemas";
import { applyLiveTick } from "../../lib/upstox/live-schemas";
import type { LiveTick } from "../../lib/upstox/live-schemas";
import type { MarketAnalysis } from "../../lib/market/types";
import { buildFifteenMinuteHistory } from "../../lib/market/fifteen-minute-outlook";
import { paperSegment } from "../../lib/market/paper-instruments";
import type { PaperSelection } from "./paper-order-form";
import { TechnicalVerdict } from "./technical-verdict";
import { OptionAnalytics } from "./option-analytics";

export function PaperVerdict({ selection, tick, enabled, onSessionExpired }: {
  selection: PaperSelection; tick?: LiveTick; enabled: boolean; onSessionExpired: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const segment = paperSegment(selection);
  const interval = selection.product === "CNC" ? "1day" : "15minute";
  const key = JSON.stringify([selection.symbol, selection.exchange, segment, interval, selection.instrument?.instrumentKey, revision]);
  const [result, setResult] = useState<{ key: string; data?: MarketAnalysis; error?: string } | null>(null);
  const current = result?.key === key ? result : null;
  const snapshot = current?.data ?? null;
  const data = useMemo(() => snapshot && tick ? applyLiveTick(snapshot, tick) : snapshot, [snapshot, tick]);
  const history = useMemo(() => snapshot?.interval === "15minute" ? buildFifteenMinuteHistory(snapshot) : null, [snapshot]);
  const symbol = selection.symbol;
  const exchange = selection.exchange;
  const instrumentKey = selection.instrument?.instrumentKey;
  useEffect(() => {
    if (!enabled || !symbol || segment === "FNO" && !instrumentKey) return;
    const controller = new AbortController();
    async function load() {
      try {
        const query = new URLSearchParams({ symbol, exchange, segment, interval });
        const response = await fetch(`/api/upstox/analysis?${query}`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Paper advice could not load. Refresh the verdict.");
        const verified = marketAnalysisSchema.parse(body);
        if (verified.symbol !== symbol || verified.exchange !== exchange || verified.segment !== segment ||
          verified.interval !== interval || segment === "FNO" && verified.instrument?.instrumentKey !== instrumentKey) {
          throw new Error("Advice did not match the paper ticket. Reselect the instrument.");
        }
        if (!controller.signal.aborted) setResult({ key, data: verified });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Paper advice failed. Refresh the verdict." });
      }
    }
    void load();
    return () => controller.abort();
  }, [enabled, symbol, exchange, segment, interval, instrumentKey, key, onSessionExpired]);
  const technicalSummary = data && <TechnicalVerdict data={data} mode={selection.product} paper
    forecastData={snapshot?.interval === "15minute" ? snapshot : null} forecastHistory={history}
    forecastLoading={false} onSessionExpired={onSessionExpired} />;
  if (!enabled || !symbol) return null;
  return <section className="mb-4 space-y-3" aria-label="Paper trading verdict">
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-sm font-semibold">Trade verdict</h3>
      <button type="button" className="secondary-button text-xs" disabled={!enabled}
        onClick={() => setRevision(value => value + 1)}>Refresh verdict</button>
    </div>
    {current?.error ? <p role="alert" className="text-xs text-negative">{current.error}</p>
      : !data ? <p role="status" className="text-xs text-muted">{enabled ? "Loading advice..." : "Connect Upstox to load advice."}</p>
        : <>
          {selection.instrument && selection.instrument.instrumentType !== "FUT" && <OptionAnalytics
            instrument={selection.instrument} data={data} mode={selection.product} onSessionExpired={onSessionExpired} />}
          {selection.instrument && selection.instrument.instrumentType !== "FUT" ? <details className="workspace-details">
            <summary>Technical direction &amp; reference levels</summary><div className="mt-3">{technicalSummary}</div>
          </details> : technicalSummary}
        </>}
    <p className="text-[10px] text-muted">Advice only; it does not approve or block paper orders. Refresh to update indicator snapshots.</p>
  </section>;
}
