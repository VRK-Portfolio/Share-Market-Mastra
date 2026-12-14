"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { optionIndexListSchema } from "../../lib/broker/fno-guide-schemas";
import { optionOpportunityRequestSchema, optionOpportunityResponseSchema } from "../../lib/broker/option-opportunity-schemas";
import type { OptionOpportunity } from "../../lib/broker/option-opportunity-schemas";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import { freshOptionTimestamp } from "../../lib/market/option-analytics";
import { money } from "./format";

type Props = {
  exchange: "NSE" | "BSE";
  onSelect: (instrument: FnoInstrument) => void;
  onSessionExpired: () => void;
};

export function OptionOpportunities(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  return <>
    <button type="button" className="secondary-button text-xs" aria-haspopup="dialog"
      onClick={() => setOpen(true)}>Contract opportunities</button>
    {open && createPortal(<dialog ref={dialog} aria-labelledby={titleId} onClose={() => setOpen(false)}
      className="fixed inset-0 m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-4xl overflow-y-auto rounded-2xl border border-line bg-panel p-5 text-xs normal-case tracking-normal text-foreground shadow-xl backdrop:bg-black/50">
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="text-lg font-semibold">Index option opportunities · {props.exchange}</h2>
        <button type="button" className="secondary-button text-xs" onClick={() => dialog.current?.close()}>Close</button>
      </div>
      <OpportunityScan key={props.exchange} {...props} onSelect={instrument => {
        props.onSelect(instrument); dialog.current?.close();
      }} />
    </dialog>, document.body)}
  </>;
}

function OpportunityScan({ exchange, onSelect, onSessionExpired }: Props) {
  const controller = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState({ targetPercent: "25", stopPercent: "15", ratePercent: "6", dividendPercent: "0" });
  const [rows, setRows] = useState<OptionOpportunity[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [status, setStatus] = useState("Starting automatic index-only scan...");
  const [busy, setBusy] = useState(false);
  const [minimum, setMinimum] = useState("60");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const startAutomaticScan = useEffectEvent(() => { void scan(); });
  useEffect(() => {
    startAutomaticScan();
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(timer); controller.current?.abort(); controller.current = null; };
  }, []);

  async function read(url: string, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(url, { cache: "no-store", signal });
    if (response.status === 401) {
      const message = "Session expired. Reconnect Kite before scanning.";
      controller.current?.abort(message);
      onSessionExpired();
      throw new Error(message);
    }
    const body: unknown = await response.json();
    if (!response.ok) {
      const message = body && typeof body === "object" && "error" in body && typeof body.error === "string"
        ? body.error : "Unable to load contracts.";
      if ([401, 403, 429].includes(response.status)) controller.current?.abort(message);
      throw new Error(message);
    }
    return body;
  }

  async function scan(underlying?: string) {
    const assumptions = optionOpportunityRequestSchema.safeParse({ exchange, underlying: underlying ?? "NIFTY", ...draft });
    if (!assumptions.success || Object.values(draft).some(value => !value.trim())) {
      setErrors(["Enter a target of 1%-500%, stop of 1%-99%, rate of -20%-50% and dividend of 0%-50%."]);
      return;
    }
    controller.current?.abort();
    const run = new AbortController();
    controller.current = run;
    setBusy(true); setErrors([]);
    if (underlying) setRows(previous => previous.filter(row => row.instrument.underlying !== underlying));
    else setRows([]);
    setStatus(underlying ? `Refreshing ${underlying}...` : "Loading supported index option underlyings...");
    try {
      const list = underlying ? [underlying] : optionIndexListSchema.parse(
        await read(`/api/kite/fno-guide?exchange=${exchange}`, run.signal),
      ).indices.filter(item => item.index.instrumentType === "IDX").map(item => {
        if (item.index.exchange !== exchange) throw new Error("Underlying list does not match the selected exchange.");
        return item.underlying;
      });
      let completed = 0;
      for (const symbol of list) {
        run.signal.throwIfAborted();
        setStatus(`Scanning ${symbol} · ${completed + 1} / ${list.length} indices. Earlier quotes may expire during the scan.`);
        try {
          const query = new URLSearchParams({ exchange, underlying: symbol, ...draft });
          const result = optionOpportunityResponseSchema.parse(await read(`/api/kite/option-opportunities?${query}`, run.signal));
          run.signal.throwIfAborted();
          if (result.underlying !== symbol || result.exchange !== exchange || result.opportunities.some(row =>
            row.instrument.exchange !== exchange || row.instrument.underlying !== symbol || row.instrument.instrumentType === "FUT")) {
            throw new Error("Contract results did not match the requested exchange and underlying.");
          }
          setNow(Date.now());
          setRows(previous => [...previous, ...result.opportunities]);
          setErrors(previous => [...previous, ...result.unavailable.map(item => `${item.symbol}: ${item.reason}`),
            ...(!result.opportunities.length && !result.unavailable.length ? [`${symbol}: No unexpired nearby CE/PE contracts.`] : [])]);
        } catch (error) {
          if (run.signal.aborted) throw error;
          setErrors(previous => [...previous, `${symbol}: ${error instanceof Error ? error.message : "Contract scan failed."}`]);
        }
        completed++;
      }
      setStatus(list.length
        ? `Scan complete · ${completed} / ${list.length} indices. Refresh stale candidates before selection.`
        : "No verified index options are available on this exchange. Stock options are excluded.");
    } catch (error) {
      if (controller.current !== run) return;
      if (run.signal.aborted) {
        setStatus(typeof run.signal.reason === "string" ? `Scan stopped: ${run.signal.reason}` : "Scan stopped. Results are partial.");
      } else {
        setErrors(previous => [...previous, error instanceof Error ? error.message : "Unable to scan options."]);
        setStatus("Scan failed. Retry when market data is available.");
      }
    } finally {
      if (controller.current === run) setBusy(false);
    }
  }

  const minimumValue = Number(minimum);
  const validMinimum = minimum.trim() !== "" && Number.isFinite(minimumValue) && minimumValue >= 0 && minimumValue <= 100;
  const visible = rows.filter(row => validMinimum && row.profitProbability * 100 >= minimumValue &&
    `${row.instrument.underlying} ${row.instrument.tradingSymbol}`.includes(search.trim().toUpperCase()))
    .sort((a, b) => b.profitProbability - a.profitProbability || b.targetProbability - a.targetProbability ||
      a.instrument.tradingSymbol.localeCompare(b.instrument.tradingSymbol));
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
  const fresh = (row: OptionOpportunity, at: number) => freshOptionTimestamp(row.premiumTime, at) && freshOptionTimestamp(row.spotTime, at);
  return <section aria-label="Option opportunity scan">
    <p className="mt-3 text-muted">Automatically scans verified indices on {exchange} when opened, using the nearest unexpired expiry and three nearest strikes per CE/PE side, not every listed contract. Stock options are excluded. Quotes are paced through Kite.</p>
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {([
        ["targetPercent", "Premium target gain (%)", 1, 500],
        ["stopPercent", "Premium stop loss (%)", 1, 99],
        ["ratePercent", "Annual risk-free rate (%)", -20, 50],
        ["dividendPercent", "Annual dividend yield (%)", 0, 50],
      ] as const).map(([field, label, min, max]) => <label key={field} className="field-label">{label}
        <input type="number" step="any" min={min} max={max} className="field mt-1 w-full" value={draft[field]} disabled={busy}
          onChange={event => {
            setDraft(previous => ({ ...previous, [field]: event.target.value }));
            setRows([]); setErrors([]); setStatus("Assumptions changed. Run a new scan.");
          }} />
      </label>)}
    </div>
    <p className="mt-2 text-muted">Editable assumptions apply to every index. Change them and rescan as needed. Target and stop are model exit levels, not submitted orders.</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className="secondary-button" disabled={busy} onClick={() => { void scan(); }}>Rescan index options</button>
      {busy && <button type="button" className="secondary-button" onClick={() => controller.current?.abort()}>Stop scan</button>}
    </div>
    <div className="mt-4 rounded-lg border border-line p-3 text-muted">
      <p><strong className="text-foreground">Model estimates, not actual win rates or guaranteed profit.</strong> Ranking uses risk-neutral probability of a gross profit when exiting at the target, stop, or expiry. It is not a forecast of market direction or an entry approval.</p>
      <p className="mt-2">A 128-step binomial model reprices options at fixed implied volatility inferred from fresh traded premiums. Monitoring is discrete, not continuous; results are sensitive to the time grid and assumptions. Fees, bid/ask spread, slippage, jumps and IV changes are excluded. Target-hit odds are separate from expiry-only POP. Maximum loss remains the entire premium, even with a stop.</p>
    </div>
    <p role="status" aria-live="polite" className="mt-3 text-muted">{status}</p>
    <div className="mt-3 grid grid-cols-2 gap-3">
      <label className="field-label">Minimum model profit probability (%)<input type="number" min="0" max="100" step="1"
        className="field mt-1 w-full" value={minimum} onChange={event => setMinimum(event.target.value)} /></label>
      <label className="field-label">Filter index / contract<input type="search" className="field mt-1 w-full" value={search}
        onChange={event => setSearch(event.target.value)} placeholder="NIFTY, SENSEX..." /></label>
    </div>
    {!validMinimum && <p role="alert" className="mt-2 text-negative">Enter a probability from 0 to 100.</p>}
    <p className="mt-3 text-muted">{visible.length} matching / {rows.length} estimated contracts, ranked by model profit probability.</p>
    {!visible.length && <p className="mt-2 text-muted">No contracts meet these filters in the results so far. A high-probability candidate is not guaranteed to exist; no substitute is selected.</p>}
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      {visible.map(row => {
        const current = fresh(row, now);
        return <article key={row.instrument.brokerSymbol} className="min-w-0 rounded-xl border border-line p-3">
          <h3 className="break-all font-mono font-semibold">{row.instrument.tradingSymbol}</h3>
          <p className="mt-1 text-muted">{row.instrument.underlying} · {row.instrument.expiry} · {row.instrument.instrumentType} · Lot {row.instrument.lotSize}</p>
          <p className="mt-2 font-semibold">Model gross profit: {percent(row.profitProbability)}</p>
          <p className="mt-1 text-muted">Target hit: {percent(row.targetProbability)} · Expiry-only POP: {percent(row.expiryProbability)}</p>
          <p className="mt-2">Premium {money(row.premium)} · Spot {money(row.spot)}</p>
          <p className="mt-1">Target {money(row.target)} · Stop {money(row.stopLoss)} · IV {row.ivPercent.toFixed(1)}%</p>
          <p className="mt-1 text-muted">Full premium at risk / lot: {money(row.maxLoss)} · Gross target gain / lot: {money((row.target - row.premium) * row.instrument.lotSize)}</p>
          <p className={`mt-2 ${current ? "text-muted" : "text-warning"}`}>
            Quote {new Date(row.premiumTime).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false })} IST
            {current ? " · Fresh snapshot" : " · Stale: refresh before selection"}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="secondary-button" disabled={!current} onClick={() => {
              if (!fresh(row, Date.now())) { setNow(Date.now()); setErrors(previous => [...previous, "Quote expired. Refresh this underlying before selection."]); return; }
              onSelect(row.instrument);
            }}>Select contract</button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => { void scan(row.instrument.underlying); }}>Refresh underlying</button>
          </div>
        </article>;
      })}
    </div>
    {!!errors.length && <details className="mt-4 rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-warning">Unavailable data / errors ({errors.length})</summary>
      <ul className="mt-2 space-y-2 text-muted">{errors.map((error, index) => <li key={index}>{error}</li>)}</ul>
    </details>}
    <p className="mt-4 text-muted">Selecting only loads the exact contract into the trading ticket. Targets and stops are not copied as an approved trade plan. No orders are placed.</p>
  </section>;
}
