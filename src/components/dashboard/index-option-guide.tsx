"use client";

import { Button, ComboBoxField, Input, SelectField, SelectItem } from "../ui/controls";
import { ComboBox, Label, ListBox } from "@heroui/react";

import { useEffect, useState } from "react";
import { fnoGuideSchema, optionIndexListSchema } from "../../lib/broker/fno-guide-schemas";
import type { FnoGuide } from "../../lib/broker/fno-guide-schemas";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import { loadOptionContractAnalysis, OptionContractAnalysisError } from "../../lib/broker/option-contract-analysis";
import { optionSideGuidance, optionStrikeMoneyness } from "../../lib/market/option-guide";
import { calculateTechnicalVerdict } from "../../lib/market/technical-verdict";
import type { MarketAnalysis } from "../../lib/market/types";
import { decimal, money } from "./format";

type ContractAnalysis = { data: MarketAnalysis; error?: never } | { error: string; data?: never };

export function IndexOptionGuide({ exchange, selected, onSelect, onSessionExpired }: {
  exchange: "NSE" | "BSE"; selected: FnoInstrument | null;
  onSelect: (instrument: FnoInstrument | null) => void; onSessionExpired: () => void;
}) {
  const [indices, setIndices] = useState<ReturnType<typeof optionIndexListSchema.parse> | null>(null);
  const [listError, setListError] = useState("");
  const [filters, setFilters] = useState<{ underlying: string; expiry: string; type: "CE" | "PE"; strike: string }>({
    underlying: selected?.underlying ?? "", expiry: selected?.instrumentType === "FUT" ? "" : selected?.expiry ?? "",
    type: selected?.instrumentType === "PE" ? "PE" : "CE",
    strike: selected?.strikePrice?.toString() ?? "",
  });
  const [listRevision, setListRevision] = useState(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: FnoGuide; error?: string } | null>(null);
  const [contractResults, setContractResults] = useState<{ key: string; entries: Record<string, ContractAnalysis> } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const key = JSON.stringify([exchange, filters, revision]);
  const current = result?.key === key ? result : null;
  const data = current?.data;
  const expiryOptions = result?.data?.underlying === filters.underlying ? result.data.expiries : [];
  const previous = result?.data;
  const chain = previous?.underlying === filters.underlying && previous.index.exchange === exchange &&
    previous.type === filters.type && (!filters.expiry || previous.expiry === filters.expiry) ? previous : null;
  const validUnderlying = indices?.indices.some(item => item.underlying === filters.underlying && item.index.exchange === exchange);
  const guidance = data ? optionSideGuidance(data.spot, data.trend, filters.type, now) : null;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/kite/fno-guide?exchange=${exchange}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(apiError(body));
        const list = optionIndexListSchema.parse(body);
        if (list.indices.some(item => item.index.exchange !== exchange)) throw new Error("Underlying list did not match the selected exchange.");
        if (controller.signal.aborted) return;
        setIndices(list);
        setListError("");
        setFilters(previous => ({ ...previous,
          underlying: list.indices.some(item => item.underlying === previous.underlying) ? previous.underlying : list.indices[0]?.underlying ?? "",
          expiry: list.indices.some(item => item.underlying === previous.underlying) ? previous.expiry : "",
          strike: list.indices.some(item => item.underlying === previous.underlying) ? previous.strike : "",
        }));
      } catch (error) {
        if (!controller.signal.aborted) setListError(error instanceof Error ? error.message : "Unable to load option underlyings.");
      }
    }
    void load();
    return () => controller.abort();
  }, [exchange, onSessionExpired, listRevision]);

  useEffect(() => {
    if (!validUnderlying) return;
    const controller = new AbortController();
    async function load() {
      try {
        const query = new URLSearchParams({ exchange, ...filters });
        const response = await fetch(`/api/kite/fno-guide?${query}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(apiError(body));
        const snapshot = fnoGuideSchema.parse(body);
        if (snapshot.underlying !== filters.underlying || snapshot.index.exchange !== exchange || snapshot.type !== filters.type ||
          (filters.expiry && snapshot.expiry !== filters.expiry) || snapshot.spot.symbol !== snapshot.index.tradingSymbol ||
          snapshot.spot.exchange !== exchange || (filters.strike && !snapshot.contracts.some(item => item.strikePrice === Number(filters.strike))) ||
          snapshot.contracts.some(item => item.exchange !== exchange ||
            item.underlying !== filters.underlying || item.instrumentType !== filters.type || item.expiry !== snapshot.expiry)) {
          throw new Error("Option guide did not match the selected underlying, expiry, strike or side. Refresh to retry.");
        }
        if (!controller.signal.aborted) { setNow(Date.now()); setResult({ key, data: snapshot }); }
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Unable to load nearby options." });
      }
    }
    void load();
    return () => controller.abort();
  }, [exchange, filters, validUnderlying, key, onSessionExpired]);

  useEffect(() => {
    if (!data) return;
    const contracts = data.contracts;
    const controller = new AbortController();
    function store(symbol: string, result: ContractAnalysis) {
      if (controller.signal.aborted) return;
      setContractResults(previous => ({
        key, entries: { ...(previous?.key === key ? previous.entries : {}), [symbol]: result },
      }));
    }
    async function load() {
      for (const [index, instrument] of contracts.entries()) {
        if (controller.signal.aborted) return;
        try {
          const analysis = await loadOptionContractAnalysis(instrument, controller.signal);
          store(instrument.brokerSymbol, { data: analysis });
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof OptionContractAnalysisError && error.status === 401) {
            controller.abort();
            onSessionExpired();
            return;
          }
          const message = error instanceof Error ? error.message : "Unable to load this option's premium analysis.";
          store(instrument.brokerSymbol, { error: message });
          if (error instanceof OptionContractAnalysisError && error.status === 429) {
            for (const remaining of contracts.slice(index + 1)) store(remaining.brokerSymbol, { error: message });
            return;
          }
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [data, key, onSessionExpired]);

  function change(update: Partial<typeof filters>) {
    setFilters(previous => ({ ...previous, ...update }));
    onSelect(null);
  }

  return <section aria-label="Stock and index option guide" className="my-3 min-w-0 rounded-xl border border-accent/30 bg-accent/5 p-3 text-xs normal-case tracking-normal">
    <div className="flex items-start justify-between gap-2">
      <div><h3 className="font-semibold text-foreground">Find options near spot</h3><p className="mt-1 text-muted">Stock or index → expiry → CE/PE → strike price</p></div>
      <Button type="button" className="secondary-button shrink-0 text-xs" onClick={() => listError ? setListRevision(value => value + 1) : setRevision(value => value + 1)}>Refresh</Button>
    </div>
    {listError && <p role="alert" className="mt-3 text-negative">{listError}</p>}
    {!indices && !listError && <p role="status" className="mt-3 text-muted">Loading verified stock and index options...</p>}
    {indices && !indices.indices.length && <p role="status" className="mt-3 text-muted">No verified stock/index options are listed. Use exact contract search below.</p>}
    {!!indices?.indices.length && <>
      <ComboBoxField aria-label="Underlying stock or index" className="terminal-combobox mt-3" allowsCustomValue
        inputValue={filters.underlying} value={validUnderlying ? filters.underlying : null}
        onInputChange={value => {
          if (value !== filters.underlying) change({ underlying: value.toUpperCase(), expiry: "", strike: "" });
        }}
        onChange={key => {
          if (key !== null) change({ underlying: String(key), expiry: "", strike: "" });
        }}>
        <Label className="field-label">Underlying stock or index</Label>
        <ComboBox.InputGroup className="terminal-combobox-input mt-1">
          <Input aria-label="Underlying stock or index" className="field w-full uppercase" maxLength={50}
            placeholder="Search NIFTY, RELIANCE..." autoComplete="off" spellCheck={false} />
          <ComboBox.Trigger aria-label="Show listed underlyings" className="px-3 text-muted">⌄</ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover className="terminal-overlay w-[var(--trigger-width)]">
          <ListBox aria-label="Listed underlyings" className="max-h-64 overflow-y-auto">
            {indices.indices.map(item => <ListBox.Item id={item.underlying} key={item.underlying} textValue={item.underlying}>
              <span className="block font-medium">{item.underlying}</span>
              <span className="block text-xs text-muted">{item.index.instrumentType === "IDX" ? "Index" : "Stock"} · {item.index.name ?? item.index.tradingSymbol}</span>
            </ListBox.Item>)}
          </ListBox>
        </ComboBox.Popover>
      </ComboBoxField>
      {!validUnderlying && <p className="mt-2 text-muted">Choose an exact stock or index from the suggestions. Only underlyings with verified listed options are supported.</p>}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <SelectField aria-label="Listed option expiry" triggerClassName="field mt-1 w-full min-w-0" value={filters.expiry || data?.expiry || ""} onChange={value => change({ expiry: value, strike: "" })} label="Listed expiry" className="field-label min-w-0">
          {!filters.expiry && !data && <SelectItem id="" textValue="Nearest expiry">Nearest expiry</SelectItem>}
          {expiryOptions.map(expiry => <SelectItem id={String(expiry)} textValue={expiry} key={expiry}>{expiry}</SelectItem>)}
        </SelectField>
        <SelectField aria-label="Option side" triggerClassName="field mt-1 w-full" value={filters.type} onChange={value => change({ type: value === "PE" ? "PE" : "CE", expiry: filters.expiry || data?.expiry || "", strike: "" })} label="Option side" className="field-label min-w-0">
          <SelectItem id="CE" textValue="CE · Call">CE · Call</SelectItem><SelectItem id="PE" textValue="PE · Put">PE · Put</SelectItem>
        </SelectField>
      </div>
      <SelectField aria-label="Listed strike price" triggerClassName="field mt-1 w-full" value={filters.strike} disabled={!chain} onChange={value => change({ strike: value, expiry: filters.expiry || chain?.expiry || "" })} label="Strike price" className="field-label mt-3 block">
          <SelectItem id="" textValue={String((chain ? `Nearest to spot · ${money(chain.nearestStrike)}` : "Choose an underlying to load strikes"))} >{chain ? `Nearest to spot · ${money(chain.nearestStrike)}` : "Choose an underlying to load strikes"}</SelectItem>
          {chain?.strikes.map(strike => <SelectItem id={String(strike)} textValue={String((money(strike)) + (strike === chain.nearestStrike ? " · Nearest to spot" : ""))} key={strike}>{money(strike)}{strike === chain.nearestStrike ? " · Nearest to spot" : ""}</SelectItem>)}
        </SelectField>
      {validUnderlying && !current && <p role="status" className="mt-3 text-muted">Loading underlying spot and listed strikes...</p>}
      {current?.error && <p role="alert" className="mt-3 text-negative">{current.error}</p>}
      {data && guidance && <>
        <div className="mt-3 rounded-lg bg-panel p-3">
          <p className="text-muted">{data.index.name ?? data.underlying} · underlying spot, not option premium</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">{money(data.spot.price)}</p>
          <p className="mt-1 text-[11px] text-muted">Last trade: {data.spot.lastTradeTime ? new Date(data.spot.lastTradeTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false }) : "Time unavailable"} IST · snapshot, refresh manually</p>
        </div>
        <p className="mt-3 font-semibold text-foreground">Nearby listed strikes · {data.type}</p>
        <p className="mt-1 text-muted">Nearest listed strike highlighted, never selected automatically. Ties use the lower strike; nearest does not mean exact ATM.</p>
        {filters.strike && <p className="mt-1 text-muted">Showing contracts around {money(Number(filters.strike))}. Nearest to spot: {money(data.nearestStrike)}.</p>}
        <p className="mt-1 text-muted">Select a contract card below to use that exact strike in the trading ticket.</p>
        <div aria-label="Nearby option strikes" className="mt-2 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
          {data.contracts.map(instrument => {
            const strike = instrument.strikePrice!;
            const nearest = strike === data.nearestStrike;
            const distance = strike - data.spot.price;
            const moneyness = optionStrikeMoneyness(data.type, strike, data.spot.price);
            const analysis = contractResults?.key === key ? contractResults.entries[instrument.brokerSymbol] : undefined;
            const verdict = analysis?.data ? calculateTechnicalVerdict(analysis.data, "MIS", now) : null;
            const balance = verdict?.directionalBalance;
            const action = verdict ? !verdict.dataReady ? "WAIT" : verdict.exitOnly ? "EXIT / AVOID" : verdict.decision : null;
            return <Button type="button" key={instrument.brokerSymbol} aria-pressed={selected?.brokerSymbol === instrument.brokerSymbol}
              className={`w-full min-w-0 flex-col items-stretch justify-start gap-0 rounded-lg border p-3 text-left text-xs break-words ${nearest ? "border-accent bg-accent/10" : "border-line bg-panel"} aria-pressed:ring-2 aria-pressed:ring-accent`}
              onClick={() => onSelect(instrument)}>
              <span className="block font-semibold text-foreground">{money(strike)} {data.type}</span>
              <span className="mt-1 block text-muted">{nearest ? "Nearest · " : ""}{moneyness} · {distance > 0 ? "+" : ""}{Number(distance.toFixed(2))} pts</span>
              <span className={`mt-2 block font-semibold ${action === "BUY" ? "text-positive" : action === "EXIT / AVOID" ? "text-negative" : "text-warning"}`}>Verdict: {action ?? (analysis?.error ? "Unavailable" : "Loading premium...")}</span>
              {balance && <span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-[11px]">
                <span className="text-positive">Bullish {decimal(balance.bullishPercent)}%</span>
                <span className="text-negative">Bearish {decimal(balance.bearishPercent)}%</span>
                {balance.neutralPercent > 0 && <span className="text-muted">Neutral {decimal(balance.neutralPercent)}%</span>}
                {balance.unavailablePercent > 0 && <span className="text-warning">Unavailable {decimal(balance.unavailablePercent)}%</span>}
              </span>}
              {verdict && !verdict.dataReady && <span className="mt-1 block text-[11px] text-warning">{verdict.reasons[0] ?? verdict.summary}</span>}
              {analysis?.error && <span role="alert" className="mt-1 block break-words text-[11px] text-negative">{analysis.error} Use Refresh to retry.</span>}
              <span className="mt-1 block text-[11px] text-muted">Lot {instrument.lotSize}{selected?.brokerSymbol === instrument.brokerSymbol ? " · Selected" : ""}</span>
            </Button>;
          })}
        </div>
        <p className="mt-2 text-[11px] text-muted">Each card uses that exact option contract&apos;s premium and 15m MIS indicators, including VWAP. Percentages are indicator agreement, not win odds; different contracts can still have equal percentages. Refresh to reload snapshots. EXIT / AVOID is not option writing.</p>
        <div role="status" className="mt-3 rounded-lg border border-line bg-panel p-3">
          <p className={`font-semibold ${guidance.action === "WAIT" ? "text-muted" : "text-accent"}`}>{guidance.action} · {data.type}{guidance.preferred ? ` · preferred side ${guidance.preferred}` : ""}</p>
          <p className="mt-1 text-muted">{guidance.reason}</p>
          <p className="mt-2 text-[11px] text-muted">Trend-only candidate, not entry approval. Confirm the option premium setup, spread, IV, time decay and risk. SELL only closes owned options; no option writing.</p>
          <details className="mt-2 text-muted"><summary className="cursor-pointer">Underlying evidence · 15m closed candles</summary>
            <p className="mt-1">EMA order, RSI, MACD and SuperTrend must all agree. This guide uses price-only checks, not VWAP/volume confirmation or the CASH breakout strategy.</p>
            {data.trend.reasons.map(reason => <p key={reason} className="mt-1">{reason}</p>)}
            {data.trend.error && <p className="mt-1 text-negative">{data.trend.error}</p>}
          </details>
        </div>
      </>}
    </>}
  </section>;
}

function apiError(body: unknown) {
  return body && typeof body === "object" && "error" in body && typeof body.error === "string"
    ? body.error : "Unable to load the option guide. Refresh to retry.";
}
