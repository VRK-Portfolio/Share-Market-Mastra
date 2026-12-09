import type { FnoInstrument } from "./instrument-schemas.ts";
import { marketAnalysisSchema } from "./market-schemas.ts";

export class OptionContractAnalysisError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "OptionContractAnalysisError";
    this.status = status;
  }
}

export async function loadOptionContractAnalysis(instrument: FnoInstrument, signal: AbortSignal) {
  const query = new URLSearchParams({
    symbol: instrument.tradingSymbol, exchange: instrument.exchange, segment: "FNO", interval: "15minute",
  });
  const response = await fetch(`/api/kite/analysis?${query}`, { cache: "no-store", signal });
  if (response.status === 401) throw new OptionContractAnalysisError("Your Kite session has expired.", 401);
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : `Unable to load this option's premium analysis (${response.status}).`;
    throw new OptionContractAnalysisError(message, response.status);
  }
  const analysis = marketAnalysisSchema.parse(body);
  const contract = analysis.instrument;
  if (analysis.segment !== "FNO" || analysis.interval !== "15minute" ||
    analysis.symbol !== instrument.tradingSymbol || analysis.exchange !== instrument.exchange ||
    contract?.brokerSymbol !== instrument.brokerSymbol || contract.expiry !== instrument.expiry ||
    contract.instrumentType !== instrument.instrumentType || contract.strikePrice !== instrument.strikePrice ||
    contract.underlying !== instrument.underlying) {
    throw new Error("Premium analysis did not match this exact option contract. Refresh to retry.");
  }
  return analysis;
}
