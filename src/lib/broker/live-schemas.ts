import { z } from "zod";
import { stockSymbolSchema } from "./instrument-schemas.ts";
import type { MarketAnalysis } from "../market/types.ts";

export const feedInstrumentSchema = z.object({
  symbol: stockSymbolSchema,
  exchange: z.enum(["NSE", "BSE"]),
  segment: z.enum(["CASH", "FNO"]),
  exchangeToken: z.string().regex(/^\d{1,20}$/),
  instrumentType: z.enum(["EQ", "IDX", "FUT", "CE", "PE"]),
});
export type FeedInstrument = z.infer<typeof feedInstrumentSchema>;
export const feedSelectionSchema = feedInstrumentSchema.pick({ symbol: true, exchange: true, segment: true });
export type FeedSelection = z.infer<typeof feedSelectionSchema>;
export const feedSelectionsSchema = z.array(feedSelectionSchema.extend({ segment: z.enum(["CASH", "FNO"]).default("CASH") }).strict()).min(1).max(50);
export type LiveTick = FeedSelection & {
  type: "tick";
  price: number;
  tradeTime: number;
  receivedAt: string;
  paperQuoteProof?: "kite:verify-rest";
};

export function applyLiveTick(analysis: MarketAnalysis, tick: LiveTick): MarketAnalysis {
  if (tick.symbol !== analysis.symbol || tick.exchange !== analysis.exchange || tick.segment !== (analysis.segment ?? "CASH") ||
    tick.tradeTime < (analysis.quote.lastTradeTime ?? 0)) return analysis;
  const previousClose = analysis.quote.previousClose;
  return {
    ...analysis,
    quote: {
      ...analysis.quote, price: tick.price, lastTradeTime: tick.tradeTime,
      change: previousClose > 0 ? tick.price - previousClose : null,
      changePercent: previousClose > 0 ? (tick.price - previousClose) / previousClose * 100 : null,
    },
  };
}
