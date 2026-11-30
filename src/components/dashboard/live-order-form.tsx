"use client";

import { useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { orderSelectionSchema } from "../../lib/broker/order-schemas";
import { fundsResponseSchema } from "../../lib/broker/portfolio-schemas";
import type { PaperQuote } from "../../lib/market/paper-trading";
import { paperSegment } from "../../lib/market/paper-instruments";
import type { PaperReferencePlan, PaperSelection } from "./paper-order-form";
import { TradingInstrumentSelection } from "./trading-instrument-selection";
import { useOrderReview } from "./use-order-review";
import { money } from "./format";

export function LiveOrderForm({ selection, onSelection, quote, connected, active, onSessionExpired, verdict, referencePlan }: {
  selection: PaperSelection; onSelection: (selection: PaperSelection) => void; quote: PaperQuote | null;
  connected: boolean; active: boolean; onSessionExpired: () => void; verdict?: ReactNode; referencePlan?: PaperReferencePlan | null;
}) {
  const order = useOrderReview(onSessionExpired);
  const { busy, preview, result, attempted, canReviewAgain } = order;
  const locked = busy || !!preview || attempted;
  const [reviewedSelection, setReviewedSelection] = useState<PaperSelection | null>(null);
  const displayedSelection = locked && reviewedSelection ? reviewedSelection : selection;
  const segment = paperSegment(displayedSelection);
  const selectionKey = JSON.stringify([selection.symbol, selection.exchange, selection.product, selection.instrument?.brokerSymbol]);
  const [previousKey, setPreviousKey] = useState(selectionKey);
  const [orderType, setOrderType] = useState<"LIMIT" | "MARKET">("LIMIT");
  const [quantity, setQuantity] = useState(String(selection.instrument?.lotSize ?? 1));
  const [limitPrice, setLimitPrice] = useState("");
  if (!locked && previousKey !== selectionKey) {
    setPreviousKey(selectionKey); setQuantity(String(selection.instrument?.lotSize ?? 1));
    setLimitPrice(""); setOrderType("LIMIT");
  }
  const lotSize = displayedSelection.instrument?.lotSize ?? 1;
  const price = orderType === "LIMIT" ? Number(limitPrice) : quote?.price;
  const units = Number(quantity);
  const validQuantity = Number.isSafeInteger(units) && units > 0 && units % lotSize === 0;
  const estimatedValue = price !== undefined && Number.isFinite(price) && price > 0 &&
    validQuantity && Number.isFinite(price * units) ? price * units : null;
  const unavailable = !connected ? "Connect Kite to trade with real money."
    : !selection.symbol || paperSegment(selection) === "FNO" && !selection.instrument ? "Select a verified stock or F&O contract." : null;
  const needsHelp = !!order.error || result?.state === "NOT_SUBMITTED" || result?.state === "UNKNOWN" ||
    result?.brokerStatus === "REJECTED" || result?.brokerStatus === "FAILED";

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active || unavailable || locked) return;
    const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
    const side = submitter instanceof HTMLButtonElement ? submitter.value : null;
    if (side !== "BUY" && side !== "SELL") {
      order.setError("Choose Review actual BUY or Review actual SELL.");
      return;
    }
    const parsed = orderSelectionSchema.safeParse({
      symbol: selection.symbol, exchange: selection.exchange, segment: paperSegment(selection), product: selection.product,
      side, orderType, quantity: units, limitPrice: orderType === "LIMIT" ? Number(limitPrice) : null, execution: "LIVE",
    });
    if (!parsed.success || !validQuantity) {
      order.setError(`Enter a valid ${orderType} order with quantity in multiples of ${lotSize}${orderType === "LIMIT" ? " and a positive limit price" : ""}.`);
      return;
    }
    setReviewedSelection(selection);
    await order.review(parsed.data);
  }

  return <div className="paper-order-form space-y-2" aria-label="Actual trading ticket">
    {active && connected ? <KiteAvailableCash onSessionExpired={onSessionExpired}
      refreshKey={JSON.stringify([result?.reference, result?.state, result?.brokerStatus])} />
      : <p className="rounded-lg border border-negative/30 bg-negative/5 px-2 py-1.5 text-xs">Kite available cash · -- · REAL MONEY</p>}
    {!preview && !attempted && <TradingInstrumentSelection actual selection={displayedSelection} onSelection={onSelection} onSessionExpired={onSessionExpired}
      disabled={!active || !connected || locked} />}
    <div className="flex flex-wrap justify-between gap-2 text-xs">
      <span>{displayedSelection.symbol || "Select an instrument"} · {displayedSelection.exchange} · {displayedSelection.product}</span>
      <span className="font-mono">{money(preview?.quotePrice ?? quote?.price)}</span>
    </div>
    {order.error && <p role="alert" className="break-words text-xs text-negative">{order.error}</p>}
    {!preview && !attempted && <div className="paper-ticket-body">
      <div className="paper-ticket-controls">
        <form noValidate onSubmit={review} aria-label="Actual order entry">
          <fieldset disabled={!active || !connected || locked} className="paper-form-grid">
            <label className="field-label col-span-2">Order type<select aria-label="Actual order type" className="field mt-1 w-full" value={orderType}
              onChange={event => setOrderType(event.target.value === "MARKET" ? "MARKET" : "LIMIT")}>
              <option>LIMIT</option><option>MARKET</option></select></label>
            <label className="field-label">{segment === "FNO" ? "Units" : "Quantity"}<input aria-label="Actual order quantity" className="field mt-1 w-full"
              type="number" min={lotSize} step={lotSize} value={quantity} onChange={event => setQuantity(event.target.value)} /></label>
            <div className="min-w-0 self-end pb-1 text-[10px] text-muted">Est. order value
              <p className="break-words font-mono text-sm font-semibold text-foreground">{money(estimatedValue)}</p>
              <p>Not margin · fees excluded</p>
            </div>
            {!locked && <dl className="col-span-2 grid grid-cols-2 gap-2 rounded-lg bg-inset p-2 text-[10px] text-muted" aria-label="Actual verdict recommended prices">
              <div><dt>Verdict entry</dt><dd className="mt-1 break-words font-mono text-sm text-foreground">{money(referencePlan?.entryPrice)}</dd></div>
              <div><dt>Verdict exit target</dt><dd className="mt-1 break-words font-mono text-sm text-foreground">{money(referencePlan?.exitPrice)}</dd></div>
            </dl>}
            {orderType === "LIMIT" && <div className="col-span-2">
              <label className="field-label">Limit price (INR)<input aria-label="Actual limit price" className="field mt-1 w-full" type="number"
                min={displayedSelection.instrument?.tickSize ?? 0.01} step={displayedSelection.instrument?.tickSize ?? 0.01}
                value={limitPrice} onChange={event => setLimitPrice(event.target.value)} /></label>
              {quote && <button type="button" className="mt-1 text-[10px] text-accent underline" onClick={() => setLimitPrice(String(quote.price))}>Use quote {money(quote.price)}</button>}
            </div>}
          </fieldset>
          {displayedSelection.instrument && <p className="mt-1 text-[10px] text-muted">Lot {lotSize} · {validQuantity ? `${units / lotSize} lots` : "Whole lots required"} · {displayedSelection.instrument.instrumentType}</p>}
          <div role="group" aria-label="Actual order actions" className="mt-2 grid grid-cols-2 gap-2">
            <button type="submit" name="side" value="BUY" className="paper-trade-button border-positive/30 bg-positive/10 text-positive"
              disabled={!active || !!unavailable || busy}>{busy ? "Reviewing..." : "Review actual BUY"}</button>
            <button type="submit" name="side" value="SELL" className="paper-trade-button border-negative/30 bg-negative/10 text-negative"
              disabled={!active || !!unavailable || busy}>{busy ? "Reviewing..." : "Review actual SELL"}</button>
          </div>
          <p className="mt-1 text-[10px] text-muted">Review only. No order is sent until you authorize and confirm.</p>
          {unavailable && <p role="status" className="mt-1 text-xs text-warning">{unavailable}</p>}
        </form>
      </div>
      {!locked && verdict && <div className="paper-ticket-verdict">{verdict}</div>}
    </div>}
    <p className="text-[11px] text-warning">No linked target, stop-loss or GTT is sent. Verdict prices are references only. Manage real exits and cancellations in Kite.{orderType === "MARKET" ? " Kite automatic market-price protection applies." : ""}</p>
    {preview && <div className="rounded-lg border border-negative/30 p-2 text-xs" aria-label="Actual order confirmation">
      <p className="font-semibold">{preview.order.side} {preview.order.quantity} {preview.order.symbol} · {preview.order.exchange} · {preview.order.product} · {preview.order.orderType} · DAY</p>
      <p className="mt-1">{preview.order.limitPrice === null ? "Market price is not guaranteed" : `Limit ${money(preview.order.limitPrice)}`} · Value {money(preview.estimatedValue)} (not margin, excludes fees)</p>
      <p className="mt-1 break-all font-mono text-[10px]">Reference: {preview.reference}</p>
      <p className="mt-1 text-[10px] text-muted">Review expires {new Date(preview.expiresAt).toLocaleTimeString("en-IN")}. Save the reference before confirming.</p>
      {!attempted && <>
        <label className="mt-2 flex items-start gap-2 text-[11px]"><input type="checkbox" checked={order.confirmed} disabled={!active || busy || !connected}
          onChange={event => order.setConfirmed(event.target.checked)} />I authorize this real-money order. No protective exit is included.</label>
        <div className="mt-2 flex gap-2">
          <button type="button" className="primary-button flex-1 text-xs" disabled={!active || !connected || busy || !order.confirmed}
            onClick={() => { if (active && connected) void order.submit(); }}>Confirm actual {preview.order.side}</button>
          <button type="button" className="secondary-button text-xs" disabled={busy} onClick={order.edit}>Edit / cancel review</button>
        </div>
      </>}
    </div>}
    {result && <div role="status" className={`rounded-lg border border-line p-2 text-xs ${needsHelp ? "text-warning" : ""}`}>
      <p className="font-semibold">Kite · {result.brokerStatus ?? result.state}</p>
      <p className="mt-1">{result.message}</p>
      {result.brokerOrderId && <p className="mt-1 break-all font-mono">Order ID: {result.brokerOrderId}</p>}
    </div>}
    <div className="flex flex-wrap gap-2">
      {attempted && <button type="button" className="secondary-button text-xs" disabled={!active || busy || !connected} onClick={() => { void order.checkStatus(); }}>Check actual order status</button>}
      {canReviewAgain && <button type="button" className="secondary-button text-xs" disabled={busy} onClick={order.reset}>New actual order</button>}
    </div>
    <details className="workspace-details text-[11px]" open={needsHelp || undefined}>
      <summary>Actual trading setup &amp; troubleshooting</summary>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-muted">
        <li>Connect Kite with an active Connect subscription and order permissions.</li>
        <li>Register the hosting server&apos;s static outbound public IP in your <a className="text-accent underline" href="https://developers.kite.trade/" target="_blank" rel="noreferrer">Kite developer app</a>, not localhost / 127.0.0.1. An ISP static IP applies only when running the server on that network.</li>
        <li>Enable F&amp;O on your account when needed. Check broker funds/margin, market hours and pending orders. Paper cash cannot fund real trades.</li>
        <li>Use whole lots and valid price ticks. Option/delivery SELL requires actual verified holdings; paper positions do not count.</li>
        <li>Configure the registered static outbound IP and KITE_LIVE_ORDERS_ENABLED=true before actual trading. Keep MongoDB available for durable order records. If outcome is UNKNOWN, check Kite by tag/reference; never submit a duplicate.</li>
      </ul>
    </details>
  </div>;
}

function KiteAvailableCash({ refreshKey, onSessionExpired }: {
  refreshKey: string; onSessionExpired: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([refreshKey, revision]);
  const [result, setResult] = useState<{ key: string; cash?: number; checkedAt?: string; error?: string } | null>(null);
  const current = result?.key === key ? result : null;
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/kite/funds", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) onSessionExpired();
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Kite available cash could not be loaded. Check your session and API permissions.");
        const parsed = fundsResponseSchema.safeParse(body);
        if (!parsed.success) throw new Error("Kite returned an invalid available cash balance.");
        if (!controller.signal.aborted) setResult({
          key, cash: parsed.data.payload.clear_cash,
          checkedAt: new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }),
        });
      } catch (error) {
        if (!controller.signal.aborted) setResult({
          key, error: error instanceof Error ? error.message : "Unable to load your Kite cash. Refresh the balance.",
        });
      }
    }
    void load();
    return () => controller.abort();
  }, [key, onSessionExpired]);
  return <div className="rounded-lg border border-negative/30 bg-negative/5 px-2 py-1.5" aria-label="Kite account cash">
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0" role="status">
        <p className="text-[10px] text-muted">Kite available cash <span className="font-semibold text-negative">· REAL MONEY</span></p>
        <p className="break-words font-mono text-base font-semibold">{current ? money(current.cash) : "Loading..."}</p>
      </div>
      <button type="button" className="shrink-0 text-[11px] text-accent underline" disabled={!current}
        onClick={() => setRevision(value => value + 1)}>Refresh balance</button>
    </div>
    {current?.checkedAt && <p className="text-[10px] text-muted">Checked {current.checkedAt} IST · Broker cash, not paper cash or withdrawable balance.</p>}
    {current?.error && <p role="alert" className="mt-1 break-words text-xs text-negative">{current.error}</p>}
  </div>;
}
