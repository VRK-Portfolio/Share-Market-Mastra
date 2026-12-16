"use client";

import { useRef, useState } from "react";
import { Button, Checkbox, NumberField } from "../ui/controls";
import { paperProtectionSchema } from "../../lib/market/paper-order-schemas";
import { paperQuoteError, positionKey } from "../../lib/market/paper-trading";
import type { PaperAccount, PaperInstruction, PaperQuote } from "../../lib/market/paper-trading";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import { paperSegment } from "../../lib/market/paper-instruments";
import { paperCharges } from "../../lib/market/paper-costs";
import { paperDefaultProtection, paperProtectionDefaults } from "../../lib/market/paper-orders";
import { fnoIntradayTiming } from "../../lib/market/market-session";
import { TradingInstrumentSelection } from "./trading-instrument-selection";
import { money } from "./format";

export type PaperSelection = { symbol: string; exchange: "NSE" | "BSE"; product: "MIS" | "CNC" | "NRML"; segment?: "CASH" | "FNO"; instrument?: FnoInstrument };
export type PaperReferencePlan = { entryPrice: number | null; exitPrice: number | null };

export function PaperOrderForm({ selection, onSelection, quote, unavailable, disabled, busy, disabledReason, submitError, submitMessage, submit, onSessionExpired, account, now = null }: {
  selection: PaperSelection; onSelection: (value: PaperSelection) => void; quote: PaperQuote | null;
  unavailable: string | null; disabled: boolean; busy: boolean; disabledReason: string | null;
  submitError: string; submitMessage: string; submit: (instruction: PaperInstruction) => Promise<boolean>;
  onSessionExpired: () => void; account: PaperAccount | null;
  now?: number | null;
}) {
  const lotSize = selection.instrument?.lotSize ?? 1;
  const segment = paperSegment(selection);
  const key = positionKey(selection);
  const [draft, setDraft] = useState<{ key: string; quantity: string; target: string | null; stop: string | null }>({
    key, quantity: String(lotSize), target: null, stop: null,
  });
  if (draft.key !== key) setDraft({ key, quantity: String(lotSize), target: null, stop: null });
  const [protect, setProtect] = useState(true);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<"idle" | "failed" | "success">("idle");
  const [submittingSide, setSubmittingSide] = useState<"BUY" | "SELL" | null>(null);
  const submitting = useRef(false);
  const pending = busy || submittingSide !== null;
  const holding = account?.positions.find(position => positionKey(position) === key);
  const option = selection.instrument?.instrumentType === "CE" || selection.instrument?.instrumentType === "PE";
  const sellUnavailable = option && !(holding && holding.quantity > 0);
  const defaults = paperProtectionDefaults(selection.instrument?.instrumentType);
  const buyProtection = paperDefaultProtection(!unavailable ? quote?.price : undefined, "BUY", selection.instrument?.tickSize, selection.instrument?.instrumentType);
  const sellProtection = paperDefaultProtection(!unavailable ? quote?.price : undefined, "SELL", selection.instrument?.tickSize, selection.instrument?.instrumentType);
  const timing = now === null ? null : fnoIntradayTiming(now);
  const units = Number(draft.quantity);
  const notional = quote ? Math.round(quote.price * 100) * units : null;
  const orderValue = !unavailable && selection.symbol && (segment !== "FNO" || selection.instrument) &&
    Number.isSafeInteger(units) && units > 0 && units % lotSize === 0 &&
    notional !== null && Number.isSafeInteger(notional) && notional > 0 ? notional / 100 : null;

  async function place(side: "BUY" | "SELL") {
    if (submitting.current || busy) return;
    setError("");
    setOutcome("idle");
    if (disabled) { setError(disabledReason ?? "Wait for the paper account to synchronize."); return; }
    if (!selection.symbol || !Number.isSafeInteger(units) || units < 1 || units % lotSize !== 0 ||
      segment === "FNO" && !selection.instrument) {
      setError("Choose a stock or verified contract and enter a positive whole-lot quantity."); return;
    }
    const reducing = !!holding && Math.sign(holding.quantity) !== (side === "BUY" ? 1 : -1);
    if (option && side === "SELL" && !reducing) {
      setError("SELL only closes owned options. Option writing is not supported."); return;
    }
    if (reducing && units > Math.abs(holding.quantity)) {
      setError("Close no more than the open quantity; close first before reversing direction."); return;
    }
    const problem = paperQuoteError(quote);
    if (!quote || quote.tradeTime === null || problem) { setError(problem ?? "Wait for a live price."); return; }
    const defaults = side === "BUY" ? buyProtection : sellProtection;
    const protection = !reducing && protect
      ? paperProtectionSchema.safeParse({
        targetPrice: draft.target === null ? defaults?.targetPrice : Number(draft.target),
        stopPrice: draft.stop === null ? defaults?.stopPrice : Number(draft.stop),
      }) : null;
    if (protection && !protection.success) { setError("Enter valid target and stop-loss prices."); return; }
    try {
      paperCharges(Math.round(quote.price * 100) * units, selection, side);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to estimate paper charges."); return;
    }
    submitting.current = true;
    setSubmittingSide(side);
    try {
      const success = await submit({ type: "TRADE", symbol: selection.symbol, exchange: selection.exchange, product: selection.product,
        ...(segment === "FNO" ? { segment: "FNO" } : {}), side, quantity: units,
        ...(quote.quoteProof ? { quoteProof: quote.quoteProof } : {}),
        clickedQuote: { price: quote.price, tradeTime: quote.tradeTime },
        ...(protection?.success ? { protection: protection.data } : {}) });
      setOutcome(success ? "success" : "failed");
    } catch (error) {
      setError(`${error instanceof Error ? error.message : "Paper submission failed."} Check balance and history before retrying.`);
    } finally { submitting.current = false; setSubmittingSide(null); }
  }
  const feedback = error || submitError ||
    (outcome === "failed" ? "Order not confirmed. Check balance and history before retrying." : "");
  const priceField = (label: string, field: "target" | "stop") => <NumberField label={label} aria-label={label}
    minValue={1} step={1}
    formatOptions={{ useGrouping: false, maximumFractionDigits: 2 }}
    value={draft[field] === null
      ? (field === "target" ? buyProtection?.targetPrice : buyProtection?.stopPrice) ?? NaN
      : draft[field] === "" ? NaN : Number(draft[field])}
    onChange={value => setDraft(previous => ({ ...previous, [field]: Number.isNaN(value) ? "" : String(value) }))} />;

  return <form noValidate className="paper-order-form" aria-label="Paper order entry"
    onSubmit={event => { event.preventDefault(); void place("BUY"); }}>
    <TradingInstrumentSelection selection={selection} onSessionExpired={onSessionExpired}
      onSelection={value => { setError(""); setOutcome("idle"); onSelection(value); }} />
    <div role="status" className="paper-order-meta">
      <span>Market order{selection.instrument ? ` · Lot ${lotSize}` : ""}</span>
      <span className="font-mono">{quote ? `Price ${money(quote.price)}` : selection.symbol ? "Waiting for price" : "--"}</span>
    </div>
    {segment === "FNO" && <section aria-label="F&O timing and risk guide" className="rounded-lg border border-line p-2 text-[11px]">
      <p role="status" className="text-warning">{selection.product === "MIS"
        ? timing ? `${timing.title}: ${timing.reason}` : "Checking intraday timing..."
        : "Carry-forward (NRML): intraday exit times are not mandatory. Recheck overnight gap risk and expiry; a stop cannot protect you while the market is closed."}</p>
      <details className="mt-2">
        <summary className="cursor-pointer">Entry / exit windows and risk plan (IST)</summary>
        <p className="mt-2">Observe 09:15-09:30; review confirmed setups 09:30-11:30; be selective 11:30-14:30.
          Avoid fresh intraday entries after 14:30; plan intraday exits by 15:15 or your broker&apos;s earlier cutoff.</p>
        <p className="mt-2">Exit when the saved target or stop is reached, or the setup fails; do not wait for the clock.
          Do not widen a stop or average down to recover losses. Expiry-day premiums can move sharply or decay quickly.</p>
        <p className="mt-2">No universally best time or optimal percentage. These are unvalidated paper-test starting points,
          not entry approval. Adjust stops to volatility and the setup&apos;s invalidation level, then size in whole lots.
          Aim for at least 2:1 gross reward/risk; fees and tick rounding reduce it.</p>
        <p className="mt-2">Keep planned loss including fees within 0.5% of account equity per trade and pause at the 1.5% daily loss guideline.
          These are advisory, not enforced. Skip if one lot exceeds your budget; 10% premium loss is not 10% account loss.</p>
        <p className="mt-2">Stops are not guaranteed fills. Bought options can lose the entire premium; futures losses can exceed margin.
          Automatic exits need an open, connected terminal and fresh quotes. Holidays and special sessions are not verified.</p>
      </details>
    </section>}
    <div className="paper-form-grid">
      <NumberField id="paper-quantity" label={segment === "FNO" ? "Units" : "Quantity"} aria-label="Paper quantity"
        minValue={lotSize} step={lotSize} isRequired formatOptions={{ useGrouping: false, maximumFractionDigits: 0 }}
        value={draft.quantity === "" ? NaN : Number(draft.quantity)}
        onChange={value => setDraft(previous => ({ ...previous, quantity: Number.isNaN(value) ? "" : String(value) }))} />
      <div className="paper-order-value">
        <span className="field-label">Value (excl. fees)</span>
        <output aria-label="Estimated paper order value">{money(orderValue)}</output>
      </div>
    </div>
    <div className="paper-protection">
      <div className="flex items-center justify-between gap-2">
        <Checkbox isSelected={protect} onChange={setProtect} className="flex flex-row">Target + stop-loss</Checkbox>
        <span className="text-[10px] text-muted">Optional</span>
      </div>
      {protect && <>
        <p className="text-[11px] text-muted">Defaults: {defaults.targetPercent}% target, {defaults.stopPercent}% stop-loss from the current {defaults.basis}, rounded to the nearest tick.
          {" "}BUY levels are shown below; edited prices apply as entered for either side.</p>
        {segment === "FNO" && <p className="text-[11px] text-warning">Editable paper-test assumptions, not optimized or guaranteed. Saved orders are unchanged.</p>}
        <div className="paper-form-grid">
          {priceField("Target price (INR)", "target")}{priceField("Stop-loss price (INR)", "stop")}
        </div>
        {!sellUnavailable && <p className="text-[11px] text-muted">
          SELL defaults: target {money(sellProtection?.targetPrice ?? null)}, stop-loss {money(sellProtection?.stopPrice ?? null)}.
        </p>}
      </>}
    </div>
    <div className="paper-order-actions" aria-label="Paper order actions" aria-busy={pending}>
      {pending ? <p role="status" className="text-xs text-accent">Updating paper account. Do not submit again.</p>
        : feedback ? <p role="alert" className="text-xs text-negative">{feedback}</p>
        : submitMessage ? <p role="status" className="text-xs text-positive">{submitMessage}</p>
        : disabled && disabledReason ? <p role="status" className="text-xs text-warning">{disabledReason}</p>
        : unavailable && selection.symbol ? <p role="status" className="text-xs text-warning">{unavailable}</p> : null}
      {sellUnavailable && !feedback && !pending && !disabled && !unavailable && <p className="text-[11px] text-muted">SELL closes owned options only.</p>}
      <p className="text-[11px] text-muted">Paper only. Fills use the displayed price when clicked, without slippage. Rs20 brokerage per fill plus taxes.
        {" "}Automatic exits require an open, connected terminal with fresh prices.</p>
      <div className="grid grid-cols-2 gap-2">
        <Button type="submit" className="paper-trade-button paper-buy-button w-full"
          disabled={disabled || pending || !!unavailable}>{submittingSide === "BUY" ? "Submitting..." : "Paper BUY"}</Button>
        <Button type="button" className="paper-trade-button paper-sell-button w-full"
          disabled={disabled || pending || sellUnavailable || !!unavailable} onClick={() => { void place("SELL"); }}>
          {submittingSide === "SELL" ? "Submitting..." : option ? "SELL to close" : "Paper SELL"}
        </Button>
      </div>
    </div>
  </form>;
}
