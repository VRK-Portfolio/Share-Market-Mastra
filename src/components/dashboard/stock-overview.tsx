
import { Button, SelectField, SelectItem } from "../ui/controls";
import type { AnalysisMode, Interval, MarketAnalysis, MarketSegment } from "../../lib/market/types";
import { decimal, money } from "./format";
import { Icon } from "./icons";
import { CashStockPicker } from "./cash-stock-picker";
import { FnoContractPicker } from "./fno-contract-picker";
import type { FnoInstrument } from "../../lib/broker/instrument-schemas";

export function StockOverview({ data, symbol, exchange, mode, interval, onIntervalChange, segment, contract, loading, onSymbolChange, onContractChange, onExchangeChange, onModeChange, onRefresh, onSessionExpired }: {
  data: MarketAnalysis | null;
  symbol: string;
  exchange: "NSE" | "BSE";
  mode: AnalysisMode;
  interval: Interval;
  onIntervalChange: (interval: Interval) => void;
  segment: MarketSegment;
  contract: FnoInstrument | null;
  onContractChange: (contract: FnoInstrument | null) => void;
  loading: boolean;
  onSymbolChange: (symbol: string) => void;
  onExchangeChange: (exchange: "NSE" | "BSE") => void;
  onModeChange: (mode: AnalysisMode) => void;
  onRefresh: () => void;
  onSessionExpired: () => void;
}) {
  const quote = data?.quote;
  return (
    <section className="panel" aria-label={segment === "FNO" ? "Contract selection and quote" : "Stock selection and quote"}>
      <div className="space-y-4 border-b border-line p-5">
        <div>
          {segment === "CASH" ? <CashStockPicker symbol={symbol} exchange={exchange} onSelect={onSymbolChange} onSessionExpired={onSessionExpired} />
            : <FnoContractPicker key={exchange} exchange={exchange} selected={contract} onSelect={onContractChange} onSessionExpired={onSessionExpired} />}
        </div>
        <div className="grid items-end gap-4 grid-cols-2 sm:grid-cols-[1fr_2fr_1fr_auto]">
          <SelectField aria-label="Exchange" triggerClassName="mt-2" value={exchange} onChange={(value) => { if (value === "NSE" || value === "BSE") onExchangeChange(value); }} label="Exchange"><SelectItem id="NSE" textValue="NSE">NSE</SelectItem><SelectItem id="BSE" textValue="BSE">BSE</SelectItem></SelectField>
          <SelectField aria-label="Analysis mode" triggerClassName="mt-2" value={mode} onChange={(value) => { if (value === "MIS" || (segment === "CASH" && value === "CNC") || (segment === "FNO" && value === "NRML")) onModeChange(value); }} label="Analysis mode"><SelectItem id="MIS" textValue="Intraday (MIS)">Intraday (MIS)</SelectItem>{segment === "CASH" ? <SelectItem id="CNC" textValue="Delivery (CNC)">Delivery (CNC)</SelectItem> : <SelectItem id="NRML" textValue="Overnight (NRML)">Overnight (NRML)</SelectItem>}</SelectField>
          <SelectField aria-label="Timeframe" triggerClassName="mt-2" value={interval} onChange={value => { if (value === "15minute" || value === "1hour" || value === "1day") onIntervalChange(value); }} label="Timeframe">
            <SelectItem id="15minute" textValue="15m">15m</SelectItem><SelectItem id="1hour" textValue="1h">1h</SelectItem><SelectItem id="1day" textValue="1D">1D</SelectItem>
          </SelectField>
          <Button type="button" className="secondary-button text-xs" onClick={onRefresh} disabled={loading || !symbol.trim()}><Icon name="refresh" className="size-4" />Refresh</Button>
        </div>
        {data?.instrument && <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer">Contract specifications</summary>
          <p className="mt-2">{data.instrument.underlying} · {data.instrument.instrumentType} · Expiry {data.instrument.expiry} · Strike {money(data.instrument.strikePrice)} · Lot size {data.instrument.lotSize} · Tick {money(data.instrument.tickSize)} · Prices are {data.instrument.instrumentType === "FUT" ? "futures prices" : "option premiums"} per unit, not underlying prices.</p>
        </details>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 p-5">
        <div className="min-w-0">
          <h2 className="break-words text-xs font-semibold">{data?.symbol || symbol || (segment === "FNO" ? "Choose a contract" : "Choose a stock")} <span className="font-normal text-muted">· {exchange} · {segment}</span></h2>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <p className="font-mono text-3xl font-semibold tracking-tight" aria-label="Latest LTP">{money(quote?.price)}</p>
            <p aria-label="Day change" className={`font-mono text-sm ${quote?.change != null ? quote.change >= 0 ? "text-positive" : "text-negative" : "text-muted"}`}>{quote?.change != null ? `${quote.change >= 0 ? "+" : ""}${decimal(quote.change)} (${quote.changePercent == null ? "--" : `${quote.changePercent >= 0 ? "+" : ""}${decimal(quote.changePercent)}` }%)` : "--"}</p>
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-5 gap-y-2 text-[11px]">
          <div><dt className="text-muted">Day high / low · snapshot</dt><dd className="mt-1 font-mono">{money(quote?.high)} / {money(quote?.low)}</dd></div>
          <div><dt className="text-muted">Last trade · IST</dt><dd className="mt-1 font-mono">{quote?.lastTradeTime == null ? "--" : new Date(quote.lastTradeTime).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })}</dd></div>
        </dl>
      </div>
    </section>
  );
}
