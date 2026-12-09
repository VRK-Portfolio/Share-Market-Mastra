import { z } from "zod";
import { fnoInstrumentSchema, stockSymbolSchema } from "./instrument-schemas.ts";

export const optionOpportunityRequestSchema = z.object({
  exchange: z.enum(["NSE", "BSE"]).default("NSE"),
  underlying: stockSymbolSchema,
  targetPercent: z.coerce.number().finite().min(1).max(500),
  stopPercent: z.coerce.number().finite().min(1).max(99),
  ratePercent: z.coerce.number().finite().min(-20).max(50),
  dividendPercent: z.coerce.number().finite().min(0).max(50),
});
const probability = z.number().finite().min(0).max(1);
export const optionOpportunitySchema = z.object({
  instrument: fnoInstrumentSchema,
  premium: z.number().positive(), spot: z.number().positive(),
  premiumTime: z.number().positive(), spotTime: z.number().positive(), computedAt: z.number().positive(),
  target: z.number().positive(), stopLoss: z.number().positive(), ivPercent: z.number().positive(),
  profitProbability: probability, targetProbability: probability, expiryProbability: probability,
  maxLoss: z.number().positive(),
});
export const optionOpportunityResponseSchema = z.object({
  underlying: stockSymbolSchema, exchange: z.enum(["NSE", "BSE"]),
  opportunities: z.array(optionOpportunitySchema),
  unavailable: z.array(z.object({ symbol: z.string(), reason: z.string() })),
});
export type OptionOpportunity = z.infer<typeof optionOpportunitySchema>;
