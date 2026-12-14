"use client";

import { Button } from "../ui/controls";

import { useCallback, useEffect, useState } from "react";
import { benchmarkSnapshotSchema } from "../../lib/broker/benchmark-schemas";
import type { BenchmarkSnapshot } from "../../lib/broker/benchmark-schemas";
import { indexTickerQuote } from "../../lib/market/index-ticker";
import { livePriceKey } from "../../lib/market/live-prices";
import { useInstrumentPrices } from "./use-instrument-prices";
import { decimal } from "./format";

const indices = [
  { label: "NIFTY 50", symbol: "NIFTY", exchange: "NSE", segment: "CASH" },
  { label: "BANK NIFTY", symbol: "BANKNIFTY", exchange: "NSE", segment: "CASH" },
  { label: "SENSEX", symbol: "SENSEX", exchange: "BSE", segment: "CASH" },
] as const;
type QuoteResult = { snapshot?: BenchmarkSnapshot; error?: string };
const signed = (value: number) => `${value > 0 ? "+" : ""}${decimal(value)}`;

export function IndexTicker({ connected, onConnectionChange }: {
  connected: boolean; onConnectionChange: (connected: boolean) => void;
}) {
  const [results, setResults] = useState<Record<string, QuoteResult>>({});
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const expired = useCallback(() => onConnectionChange(false), [onConnectionChange]);
  const live = useInstrumentPrices([...indices], connected, expired, 1000);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    const clock = setInterval(() => setNow(Date.now()), 5000);
    let timer: ReturnType<typeof setTimeout>;
    async function load(index: typeof indices[number]) {
      try {
        const query = new URLSearchParams({ exchange: index.exchange, symbol: index.symbol });
        const response = await fetch(`/api/kite/benchmark?${query}`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
        if (response.status === 401) { controller.abort(); expired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : `Unable to load ${index.label} (${response.status}).`);
        const snapshot = benchmarkSnapshotSchema.parse(body);
        if (snapshot.symbol !== index.symbol || snapshot.exchange !== index.exchange) {
          throw new Error(`The quote does not match ${index.label}.`);
        }
        if (!controller.signal.aborted) setResults(previous => ({ ...previous, [index.symbol]: { snapshot } }));
      } catch (error) {
        if (!controller.signal.aborted) setResults(previous => ({
          ...previous, [index.symbol]: { snapshot: previous[index.symbol]?.snapshot,
            error: error instanceof Error ? error.message : `Unable to load ${index.label}.` },
        }));
      }
    }
    async function refresh(initial = false) {
      if (initial || !document.hidden) await Promise.all(indices.map(load));
      if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 60_000);
    }
    timer = setTimeout(() => { void refresh(true); }, 0);
    return () => { controller.abort(); clearInterval(clock); clearTimeout(timer); };
  }, [connected, expired, revision]);

  const failed = connected && (live.error || Object.values(results).some(result => result.error));
  return <section aria-label="Market indices" className="min-w-0 flex-1">
    <div className="flex gap-2 overflow-x-auto">
      {indices.map(index => {
        const result = connected ? results[index.symbol] : undefined;
        const quote = result?.snapshot ? indexTickerQuote(result.snapshot, live.prices[livePriceKey(index)], now) : null;
        const tone = quote?.direction === "Bullish" ? "text-positive" : quote?.direction === "Bearish" ? "text-negative" : "text-muted";
        const timestamp = quote?.quoteTime == null ? "" : new Date(quote.quoteTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
        return <div key={index.symbol} aria-label={index.label} className="shrink-0 rounded-lg border border-line bg-background px-3 py-1.5">
          <div className="flex items-center justify-between gap-3 text-[10px]">
            <span className="font-semibold">{index.label}</span>
            <span className="text-muted" title={timestamp ? `Quote time: ${timestamp} IST` : undefined}>
              {!connected ? "Connect Kite" : result?.error ? "Refresh failed" : quote ? quote.fresh ? quote.source : "Stale" : "Loading..."}
            </span>
          </div>
          <p className={`mt-0.5 whitespace-nowrap font-mono text-xs ${tone}`}>
            {decimal(quote?.price)}{quote && <span className="ml-2 text-[10px]">{signed(quote.change)} ({signed(quote.changePercent)}%)</span>}
          </p>
          {quote && <p className={`text-[9px] ${tone}`}>{quote.direction}{quote.fresh ? " today" : timestamp ? ` · ${timestamp} IST` : " · quote time unavailable"}</p>}
          {result?.error && <p role="status" className="max-w-44 text-[10px] text-warning">{result.error}</p>}
        </div>;
      })}
    </div>
    {failed && <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]">
      {live.error && <p role="status" className="max-w-sm text-warning">Index stream unavailable: {live.error} Snapshot refresh remains active.</p>}
      <Button type="button" className="text-accent underline" onClick={() => { live.reconnect(); setRevision(value => value + 1); }}>Retry index prices</Button>
    </div>}
    <p className="sr-only">Green or bullish means above the previous close; red or bearish means below it. Flat or stale prices are neutral. These are day changes, not technical trade signals.</p>
  </section>;
}
