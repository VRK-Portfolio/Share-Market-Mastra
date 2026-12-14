"use client";

import { Button, ComboBoxField, Input, SelectField, SelectItem } from "../ui/controls";
import { ComboBox, Label, ListBox, Popover } from "@heroui/react";

import { useEffect, useState } from "react";
import { instrumentSearchResponseSchema } from "../../lib/broker/instrument-schemas";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";
import { money } from "./format";
import { IndexOptionGuide } from "./index-option-guide";
import { OptionOpportunities } from "./option-opportunities";

export function FnoContractPicker({ exchange, selected, onSelect, onSessionExpired, compact = false }: {
  exchange: "NSE" | "BSE";
  selected: FnoInstrument | null;
  onSelect: (instrument: FnoInstrument | null) => void;
  onSessionExpired: () => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [filters, setFilters] = useState({ q: selected?.tradingSymbol ?? "", type: "ALL", expiry: "", strike: "", page: 1 });
  const selectedSymbol = selected?.brokerSymbol ?? null;
  const [selectionSource, setSelectionSource] = useState(selectedSymbol);
  if (selectionSource !== selectedSymbol) {
    setSelectionSource(selectedSymbol);
    if (selected) setFilters({ q: selected.tradingSymbol, type: "ALL", expiry: "", strike: "", page: 1 });
  }
  const [result, setResult] = useState<{
    key: string; data?: ReturnType<typeof instrumentSearchResponseSchema.parse>; error?: string;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const q = filters.q.trim().toUpperCase();
  const key = JSON.stringify([filters, exchange, revision]);
  const current = result?.key === key ? result : null;
  const loading = q.length >= 2 && !current;
  const matches = current?.data?.instruments;

  useEffect(() => {
    if (!open || q.length < 2) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const query = new URLSearchParams({
          q, exchange, segment: "FNO", type: filters.type, expiry: filters.expiry, strike: filters.strike, page: String(filters.page),
        });
        const response = await fetch(`/api/kite/instruments?${query}`, { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Unable to search Kite F&O contracts.");
        const data = instrumentSearchResponseSchema.parse(body);
        if (data.page !== filters.page || data.instruments.some((item) => item.exchange !== exchange)) {
          throw new Error("The contract search did not match your exchange or page. Retry search.");
        }
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Unable to search contracts." });
      }
    }, 400);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [q, filters, exchange, key, open, onSessionExpired]);

  function change(name: "q" | "type" | "expiry" | "strike", value: string) {
    setFilters((current) => ({ ...current, [name]: value, page: 1 }));
    setOpen(true);
    onSelect(null);
  }

  function select(key: string) {
    const instrument = matches?.find(instrument => instrument.brokerSymbol === key);
    if (!instrument) return;
    setFilters((current) => ({ ...current, q: instrument.tradingSymbol, page: 1 }));
    setSelectionSource(instrument.brokerSymbol);
    setOpen(false);
    setGuideOpen(false);
    onSelect(instrument);
  }

  return (
    <div className="min-w-0 flex-1">
      {!compact && <div className="mb-3 flex flex-wrap gap-2">
      <Popover isOpen={guideOpen} onOpenChange={setGuideOpen}>
      <Button type="button" className="secondary-button text-xs"
        onPress={() => setOpen(false)}>{compact ? "Option guide" : "Find options near spot"}</Button>
      <Popover.Content placement="bottom start" className="terminal-overlay max-h-[min(42rem,80dvh)] w-[min(36rem,calc(100vw-2rem))] overflow-y-auto">
      <Popover.Dialog aria-label="Find stock and index options near spot" className="p-4">
      <IndexOptionGuide key={exchange} exchange={exchange} selected={selected}
        onSessionExpired={onSessionExpired} onSelect={instrument => {
          setFilters({ q: instrument?.tradingSymbol ?? "", type: "ALL", expiry: "", strike: "", page: 1 });
          setOpen(false); onSelect(instrument);
        }} />
      </Popover.Dialog>
      </Popover.Content>
      </Popover>
      <OptionOpportunities exchange={exchange} onSessionExpired={onSessionExpired} onSelect={instrument => {
        setFilters({ q: instrument.tradingSymbol, type: "ALL", expiry: "", strike: "", page: 1 });
        setSelectionSource(instrument.brokerSymbol);
        setOpen(false); setGuideOpen(false); onSelect(instrument);
      }} />
      <Popover>
        <Button type="button" className="secondary-button text-xs">Contract filters</Button>
        <Popover.Content placement="bottom start" className="terminal-overlay w-[min(24rem,calc(100vw-2rem))]">
          <Popover.Dialog aria-label="Contract filters" className="grid grid-cols-2 gap-4 p-4">
            <SelectField aria-label="Contract type" triggerClassName="mt-2" value={filters.type} onChange={(value) => change("type", value)} label="Contract type" className="col-span-2">
              <SelectItem id="ALL" textValue="All futures/options">All futures/options</SelectItem>
              <SelectItem id="FUT" textValue="Futures">Futures</SelectItem>
              <SelectItem id="CE" textValue="Call options (CE)">Call options (CE)</SelectItem>
              <SelectItem id="PE" textValue="Put options (PE)">Put options (PE)</SelectItem>
            </SelectField>
            <label className="field-label min-w-0">Expiry (optional)<Input aria-label="Contract expiry" type="date" className="field mt-2 w-full" value={filters.expiry} onChange={(event) => change("expiry", event.target.value)} /></label>
            <label className="field-label min-w-0">Strike (optional)<Input aria-label="Option strike" type="number" min="0.01" step="any" className="field mt-2 w-full" value={filters.strike} onChange={(event) => change("strike", event.target.value)} /></label>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      </div>}
      <ComboBoxField aria-label="Selected contract" className="terminal-combobox" allowsCustomValue allowsEmptyCollection
        items={matches ?? []} inputValue={filters.q} value={selected?.brokerSymbol ?? null} onOpenChange={setOpen}
        onInputChange={value => { if (value !== filters.q) change("q", value); }}
        onChange={key => { if (key !== null) select(String(key)); }}>
      <Label className="field-label">{compact ? "Contract" : "Selected contract"}</Label>
      <ComboBox.InputGroup className={`terminal-combobox-input ${compact ? "mt-1" : "mt-2"}`}>
        <Input aria-label="Selected contract" name="contract-search" className="field w-full pr-16 uppercase" maxLength={50}
          placeholder="Search NIFTY, RELIANCE..." autoComplete="off" spellCheck={false}
          onFocus={() => setOpen(true)} />
        <ComboBox.Trigger aria-label="Show matching contracts" className="px-3 text-[10px] font-medium text-muted">FNO</ComboBox.Trigger>
      </ComboBox.InputGroup>
        <ComboBox.Popover className="terminal-overlay max-h-[70dvh] w-[max(var(--trigger-width),min(28rem,calc(100vw-2rem)))] max-w-[calc(100vw-2rem)] overflow-y-auto p-3">
          {q.length < 2 && <p role="status" className="mt-3 text-xs text-muted">Type at least 2 characters to search contracts.</p>}
          {loading && <p role="status" className="mt-3 text-xs text-muted">Searching Kite&apos;s instrument catalog...</p>}
          {current?.error && <div className="mt-3"><p role="alert" className="text-xs text-negative">{current.error}</p><Button type="button" className="secondary-button mt-2 text-xs" onClick={() => setRevision((value) => value + 1)}>Retry contract search</Button></div>}
          {current?.data && <p role="status" className="my-3 text-xs text-muted">{current.data.total} matching contracts · page {current.data.page}</p>}
          <ListBox aria-label="Matching contracts" className="mt-2 max-h-64 overflow-y-auto" items={matches ?? []}>
            {instrument => <ListBox.Item id={instrument.brokerSymbol} textValue={instrument.tradingSymbol} className="rounded-lg p-3 text-xs">
              <span className="block break-all font-mono font-semibold">{instrument.tradingSymbol}</span>
              <span className="mt-1 block text-muted">{instrument.exchange} · {instrument.underlying} · {instrument.instrumentType} · {instrument.expiry}{instrument.strikePrice !== null ? ` · ${money(instrument.strikePrice)}` : ""} · Lot {instrument.lotSize}</span>
            </ListBox.Item>}
          </ListBox>
          {matches && !matches.length && <p role="status" className="mt-3 text-xs text-muted">No contracts match these filters. Try another expiry, strike or type.</p>}
          {current?.data && <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" className="secondary-button text-xs" disabled={filters.page === 1} onClick={() => setFilters((value) => ({ ...value, page: value.page - 1 }))}>Previous contracts</Button>
            <Button type="button" className="secondary-button text-xs" disabled={!current.data.hasMore} onClick={() => setFilters((value) => ({ ...value, page: value.page + 1 }))}>Next contracts</Button>
          </div>}
          <p className="mt-3 text-[11px] text-muted">Choose an exact, unexpired contract. Catalog matches do not confirm trading eligibility or F&O market-data access.</p>
        </ComboBox.Popover>
      </ComboBoxField>
    </div>
  );
}
