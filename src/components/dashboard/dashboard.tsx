"use client";

import { useCallback, useState } from "react";
import { Header } from "./header";
import { Icon } from "./icons";
import { KitePortfolio } from "./kite-portfolio";
import { LiveStockAnalysis } from "./live-stock-analysis";
import { PaperTrading } from "./paper-trading";
import type { MarketSegment } from "../../lib/market/types";
import type { AnalysisLink } from "../../lib/market/analysis-link";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import type { PaperSelection } from "./paper-order-form";

export function Dashboard({ terminalExpiresAt, segment = "CASH", initialSelection, initialSelectionError }: {
  terminalExpiresAt: string; segment?: MarketSegment; initialSelection?: AnalysisLink; initialSelectionError?: string;
}) {
  const [connected, setConnected] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [paperSelection, setPaperSelection] = useState<PaperSelection | null>(null);
  const onFnoSelectionChange = useCallback((instrument: FnoInstrument | null, product: "MIS" | "NRML") => {
    setPaperSelection(instrument ? { symbol: instrument.tradingSymbol, exchange: instrument.exchange,
      product, segment: "FNO", instrument } : null);
  }, []);
  const onConnectionChange = useCallback((value: boolean) => {
    setConnected(value);
    if (!value) setPaperSelection(null);
    if (value) setSessionExpired(false);
  }, []);
  const onSessionExpired = useCallback(() => {
    setConnected(false);
    setSessionExpired(true);
    setPaperSelection(null);
  }, []);

  return (
    <div className="min-h-screen bg-background">
      <a href="#market-workspace" className="sr-only z-50 rounded-lg bg-panel px-4 py-3 focus:not-sr-only focus:fixed focus:left-4 focus:top-4">Skip to workspace</a>
      <Header connected={connected} onConnectionChange={onConnectionChange} terminalExpiresAt={terminalExpiresAt} />
      <main id="market-workspace" tabIndex={-1} className="app-main pb-[calc(7rem+env(safe-area-inset-bottom))]">
        <div className="app-page-heading">
          <div>
            <p className="eyebrow">{segment === "FNO" ? "Derivatives" : "Research & analysis"}</p>
            <h1 className="app-page-title">{segment === "FNO" ? "Futures & options" : "Trading workspace"}</h1>
            <p className="app-page-description">{segment === "FNO" ? "Explore contracts, evaluate setups and manage your next move." : "A clearer view of the markets. Research stocks and track your portfolio in one place."}</p>
          </div>
          <span className="app-status"><span className={`size-1.5 rounded-full ${connected ? "bg-positive" : "bg-muted"}`} />{connected ? "Kite connected" : "Awaiting Kite connection"}</span>
        </div>
        {sessionExpired && <p role="alert" className="rounded-xl border border-negative/25 bg-negative/5 px-5 py-3 text-sm text-negative">Your Kite session has expired. Connect again to reload your portfolio and market data.</p>}
        {initialSelectionError && <p role="alert" className="text-sm text-negative">{initialSelectionError}</p>}
        <div className="grid items-start gap-5 2xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
        <div className="min-w-0">{connected
          ? <LiveStockAnalysis key={`${segment}:${initialSelection?.symbol ?? ""}:${initialSelection?.exchange ?? ""}:${initialSelection?.mode ?? ""}`}
            segment={segment} initialSelection={initialSelection} onSessionExpired={onSessionExpired}
            onFnoSelectionChange={onFnoSelectionChange} />
          : <section className="panel p-5 sm:p-6" aria-label={segment === "FNO" ? "Contract search" : "Stock search"}>
            <div className="mb-5 flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-xl bg-accent/8 text-accent"><Icon name="search" className="size-5" /></span>
              <div><h2 className="text-base font-semibold">{segment === "FNO" ? "Contract research" : "Stock research"}</h2><p className="mt-1 text-xs text-muted">Your next decision starts with better context</p></div>
            </div>
            <div className="app-empty">
              <span className="mb-5 flex size-14 items-center justify-center rounded-2xl border border-line bg-panel text-accent"><Icon name="chart" className="size-7" /></span>
              <h3 className="text-base font-semibold">Your market workspace is ready</h3>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">Connect Kite using the control above to select a {segment === "FNO" ? "contract" : "stock"}, explore charts and review technical insights.</p>
              <span className="mt-5 inline-flex items-center gap-1.5 text-xs text-muted"><Icon name="shield" className="size-3.5" />No sample prices. Your decisions, real data.</span>
            </div>
          </section>}</div>
        <KitePortfolio connected={connected} onSessionExpired={onSessionExpired} />
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-[10px] text-muted"><p className="flex items-center gap-1.5"><Icon name="bolt" className="size-3 text-accent" /><span className="font-medium text-foreground">TradeTerminal</span><span className="mx-1">/</span>Kite portfolio &amp; market data</p><p>Kite snapshots · technicalindicators · Not investment advice</p></footer>
      </main>
      <PaperTrading key={`${segment}:${connected ? "paper-connected" : "paper-disconnected"}`}
        connected={connected} segment={segment} onSessionExpired={onSessionExpired}
        workspaceSelection={segment === "FNO" ? paperSelection : null} />
    </div>
  );
}
