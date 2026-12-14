"use client";

import { Button, ComboBoxField, Input } from "../ui/controls";
import { ComboBox, Label, ListBox } from "@heroui/react";

import { useEffect, useState } from "react";
import { cashInstrumentSearchResponseSchema } from "../../lib/broker/instrument-schemas";

type SearchResponse = ReturnType<typeof cashInstrumentSearchResponseSchema.parse>;

export function CashStockPicker({ symbol, exchange, onSelect, onSessionExpired, compact = false }: {
  symbol: string;
  exchange: "NSE" | "BSE";
  onSelect: (symbol: string) => void;
  onSessionExpired: () => void;
  compact?: boolean;
}) {
  const [queryState, setQueryState] = useState({ symbol, text: symbol });
  const query = symbol && queryState.symbol !== symbol ? symbol : queryState.text;
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: SearchResponse; error?: string } | null>(null);
  const q = query.trim().toUpperCase();
  const key = JSON.stringify([q, exchange, revision]);
  const current = result?.key === key ? result : null;
  const matches = current?.data?.instruments;

  useEffect(() => {
    if (!open || q.length < 2) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const response = await fetch(`/api/kite/instruments?${new URLSearchParams({ q, exchange, segment: "CASH" })}`,
          { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onSessionExpired(); return; }
        const body: unknown = await response.json();
        if (!response.ok) throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Unable to search Kite stocks.");
        const data = cashInstrumentSearchResponseSchema.parse(body);
        if (data.q !== q || data.exchange !== exchange || data.page !== 1 ||
          data.instruments.some((instrument) => instrument.exchange !== exchange)) {
          throw new Error("The stock search did not match your query or exchange. Retry search.");
        }
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Unable to search Kite stocks." });
      }
    }, 400);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [q, exchange, key, open, onSessionExpired]);

  function select(symbol: string) {
    const instrument = matches?.find(instrument => instrument.tradingSymbol === symbol);
    if (!instrument) return;
    setQueryState({ symbol: instrument.tradingSymbol, text: instrument.tradingSymbol });
    setOpen(false);
    onSelect(instrument.tradingSymbol);
  }

  return <ComboBoxField aria-label="Stock symbol" className="terminal-combobox min-w-0 flex-1" allowsCustomValue allowsEmptyCollection
    items={matches ?? []} inputValue={query} value={symbol || null} onOpenChange={setOpen}
    onChange={key => { if (key !== null) select(String(key)); }}
    onInputChange={text => {
      if (text === query) return;
      setQueryState({ symbol: "", text }); setOpen(true); onSelect("");
    }}>
    <Label className="field-label">Stock name or symbol</Label>
    <ComboBox.InputGroup className={`terminal-combobox-input ${compact ? "mt-1" : "mt-2"}`}>
      <Input aria-label="Stock symbol" name="stock-search" className="field w-full pr-16" maxLength={100} autoComplete="off" spellCheck={false}
        placeholder="Name or symbol, e.g. Reliance"
        onFocus={() => setOpen(true)} />
      <ComboBox.Trigger aria-label="Show matching stocks" className="px-3 text-[10px] font-medium text-muted">CASH</ComboBox.Trigger>
    </ComboBox.InputGroup>
      <ComboBox.Popover className="terminal-overlay w-[var(--trigger-width)] min-w-64 max-w-[calc(100vw-2rem)] p-2">
        {!current && <p role="status" className="p-2 text-xs text-muted">{q.length < 2 ? "Type at least 2 characters to search stocks." : "Searching Kite stocks..."}</p>}
        {current?.error && <div className="p-2">
          <p role="alert" className="text-xs text-negative">{current.error}</p>
          <Button type="button" className="secondary-button mt-2 text-xs" onPointerDown={(event) => event.preventDefault()}
            onClick={() => setRevision((value) => value + 1)}>Retry stock search</Button>
        </div>}
        <ListBox aria-label="Matching stocks" className="max-h-64 overflow-y-auto" items={matches ?? []}>
          {instrument => <ListBox.Item id={instrument.tradingSymbol} textValue={instrument.tradingSymbol} className="rounded-lg p-3 text-xs">
            <span className="block font-mono font-semibold">{instrument.tradingSymbol} · {instrument.exchange}</span>
            {instrument.name && <span className="mt-1 block text-muted">{instrument.name}</span>}
          </ListBox.Item>}
        </ListBox>
        {matches && !matches.length && <p role="status" className="p-2 text-xs text-muted">No matching stocks on {exchange}. Try another name or symbol.</p>}
        {current?.data?.hasMore && <p className="p-2 text-xs text-muted">Showing the first 30 of {current.data.total} matches. Type more characters to narrow the search.</p>}
      </ComboBox.Popover>
  </ComboBoxField>;
}
