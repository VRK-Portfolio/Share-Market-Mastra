"use client";

import { Fieldset, SelectField, SelectItem } from "../ui/controls";

import { CashStockPicker } from "./cash-stock-picker";
import { FnoContractPicker } from "./fno-contract-picker";
import { paperSegment } from "../../lib/market/paper-instruments";
import type { PaperSelection } from "./paper-order-form";

export function TradingInstrumentSelection({ selection, onSelection, onSessionExpired, disabled = false }: {
  selection: PaperSelection; onSelection: (selection: PaperSelection) => void; onSessionExpired: () => void;
  disabled?: boolean;
}) {
  const segment = paperSegment(selection);
  const prefix = "Paper";
  return <Fieldset disabled={disabled} className="paper-form-grid paper-ticket-selection">
    <div className="col-span-2 [&>.field-label]:min-w-0 [&>.field-label]:max-w-none">
      {segment === "FNO" ? <FnoContractPicker key={selection.exchange} exchange={selection.exchange} compact
        selected={selection.instrument ?? null} onSelect={instrument => {
          onSelection({ ...selection, symbol: instrument?.tradingSymbol ?? "", instrument: instrument ?? undefined });
        }} onSessionExpired={onSessionExpired} />
        : <CashStockPicker symbol={selection.symbol} exchange={selection.exchange} compact
          onSelect={symbol => onSelection({ ...selection, symbol })} onSessionExpired={onSessionExpired} />}
    </div>
    <SelectField aria-label={`${prefix} exchange`} triggerClassName="mt-1 w-full" value={selection.exchange} onChange={value => onSelection({ ...selection, exchange: value === "BSE" ? "BSE" : "NSE", symbol: "", instrument: undefined })} label="Exchange">
      <SelectItem id="NSE" textValue="NSE">NSE</SelectItem><SelectItem id="BSE" textValue="BSE">BSE</SelectItem></SelectField>
    <SelectField aria-label={`${prefix} product`} triggerClassName="mt-1 w-full" value={selection.product} onChange={value => onSelection({ ...selection, product: value === "CNC" ? "CNC" : value === "NRML" ? "NRML" : "MIS" })} label="Holding period">
      <SelectItem id="MIS" textValue="Intraday (MIS)">Intraday (MIS)</SelectItem>{segment === "FNO" ? <SelectItem id="NRML" textValue="Overnight (NRML)">Overnight (NRML)</SelectItem> : <SelectItem id="CNC" textValue="Carry-forward (CNC)">Carry-forward (CNC)</SelectItem>}
    </SelectField>
  </Fieldset>;
}
