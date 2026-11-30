"use client";

import { CashStockPicker } from "./cash-stock-picker";
import { FnoContractPicker } from "./fno-contract-picker";
import { paperSegment } from "../../lib/market/paper-instruments";
import type { PaperSelection } from "./paper-order-form";

export function TradingInstrumentSelection({ selection, onSelection, onSessionExpired, actual = false, disabled = false }: {
  selection: PaperSelection; onSelection: (selection: PaperSelection) => void; onSessionExpired: () => void;
  actual?: boolean; disabled?: boolean;
}) {
  const segment = paperSegment(selection);
  const prefix = actual ? "Actual" : "Paper";
  return <fieldset disabled={disabled} className="paper-form-grid paper-ticket-selection">
    <div className="col-span-2 [&>.field-label]:min-w-0 [&>.field-label]:max-w-none">
      {segment === "FNO" ? <FnoContractPicker key={selection.exchange} exchange={selection.exchange} compact
        selected={selection.instrument ?? null} onSelect={instrument => {
          onSelection({ ...selection, symbol: instrument?.tradingSymbol ?? "", instrument: instrument ?? undefined });
        }} onSessionExpired={onSessionExpired} />
        : <CashStockPicker symbol={selection.symbol} exchange={selection.exchange}
          onSelect={symbol => onSelection({ ...selection, symbol })} onSessionExpired={onSessionExpired} />}
    </div>
    <label className="field-label">Exchange<select aria-label={`${prefix} exchange`} className="field mt-1 w-full" value={selection.exchange}
      onChange={event => onSelection({ ...selection, exchange: event.target.value === "BSE" ? "BSE" : "NSE", symbol: "", instrument: undefined })}>
      <option>NSE</option><option>BSE</option></select></label>
    <label className="field-label">Holding period<select aria-label={`${prefix} product`} className="field mt-1 w-full" value={selection.product}
      onChange={event => onSelection({ ...selection, product: event.target.value === "CNC" ? "CNC" : event.target.value === "NRML" ? "NRML" : "MIS" })}>
      <option value="MIS">Intraday (MIS)</option>{segment === "FNO" ? <option value="NRML">Overnight (NRML)</option> : <option value="CNC">Carry-forward (CNC)</option>}
    </select></label>
  </fieldset>;
}
