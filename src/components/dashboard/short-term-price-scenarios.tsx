"use client";

import { useEffect, useId, useState } from "react";
import { calculateShortTermScenarios } from "../../lib/market/short-term-scenarios";
import type { MarketAnalysis } from "../../lib/market/types";
import { money } from "./format";

export function ShortTermPriceScenarios({ data, loading, error, collapsed = false }: {
  data: MarketAnalysis | null; loading: boolean; error?: string; collapsed?: boolean;
}) {
  const titleId = useId();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const scenarios = calculateShortTermScenarios(data, now);
  const status = error ? " · Unavailable" : loading ? " · Loading" : !scenarios.available ? " · Unavailable" : "";
  const content = <>
    {loading ? <p role="status" className="mt-3 text-xs text-muted">Loading a dedicated 15-minute snapshot for short-term estimates...</p>
      : error ? <p role="alert" className="mt-3 text-xs text-negative">15-minute data could not load: {error} No higher-timeframe ATR is substituted.</p>
        : !scenarios.available ? <p role="status" className="mt-3 text-xs text-muted">Estimate unavailable: {scenarios.reason}</p>
          : <>
            <p className="mt-2 text-[11px] text-muted">15-minute bias: {scenarios.bias} · Reference {money(scenarios.referencePrice)} · ATR {money(scenarios.atr)}</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {scenarios.rows.map(row => <div key={row.minutes} className="rounded-xl border border-line bg-panel p-2">
                <h3 className="text-[11px] font-semibold">{row.minutes}-minute range · through {new Date(row.endsAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST</h3>
                {row.available ? <p className="mt-1 font-mono text-sm">{money(row.lowerPrice)} - {money(row.upperPrice)}</p>
                  : <p className="mt-1 text-xs text-muted">Unavailable: {row.reason}</p>}
              </div>)}
            </div>
            <p className="mt-2 text-[11px] text-muted" title={new Date(scenarios.snapshotAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}>Snapshot {new Date(scenarios.snapshotAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST · always uses 15-minute indicators.</p>
          </>}
    <p className="mt-2 text-[11px] text-warning">Estimated ranges, not guaranteed future prices or trade targets.</p>
    <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer">Range assumptions - not guaranteed prices</summary><p className="mt-2">Heuristic continuation ranges, not guaranteed prices, calibrated confidence intervals or the 2R/3R trade targets. At 15 minutes: bullish range = price - 0.5xATR to price + ATR; bearish is the inverse; neutral is +/-ATR. At 30 minutes distances scale by sqrt(2). Ranges can be exceeded. No model calls or orders are triggered.</p></details>
  </>;
  if (collapsed) return <details className="workspace-details mt-3" aria-label="Next 15 to 30 minute price scenarios">
    <summary>15-30m scenarios{status}</summary>{content}
  </details>;
  return <section className="panel p-4" aria-labelledby={titleId}>
    <h2 id={titleId} className="text-xs font-semibold">15-30m price scenarios{status}</h2>
    {content}
  </section>;
}
