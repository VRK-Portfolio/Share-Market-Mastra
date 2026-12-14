import { z } from "zod";

export const stockSymbolSchema = z.string().trim().toUpperCase().regex(
  /^[A-Z0-9][A-Z0-9&._-]{0,49}$/,
  "Enter an exact trading symbol.",
);
// Read old saved identities without changing contract IDs or retaining the old key on writes.
export function migrateInstrumentIdentity(value: unknown, context: z.RefinementCtx): unknown {
  if (!value || typeof value !== "object" || !("growwSymbol" in value)) return value;
  const { growwSymbol, ...rest } = value;
  if ("brokerSymbol" in rest && rest.brokerSymbol !== growwSymbol) {
    context.addIssue({ code: "custom", path: ["brokerSymbol"], message: "Saved broker instrument identities conflict." });
    return z.NEVER;
  }
  return { ...rest, brokerSymbol: growwSymbol };
}

export const fnoInstrumentSchema = z.preprocess(migrateInstrumentIdentity, z.object({
  exchange: z.enum(["NSE", "BSE"]),
  tradingSymbol: stockSymbolSchema,
  brokerSymbol: z.string().min(1).max(120),
  underlying: stockSymbolSchema,
  instrumentType: z.enum(["FUT", "CE", "PE"]),
  expiry: z.iso.date(),
  strikePrice: z.number().finite().positive().nullable(),
  lotSize: z.number().int().positive(),
  tickSize: z.number().finite().positive(),
}).refine((instrument) => instrument.instrumentType === "FUT"
  ? instrument.strikePrice === null : instrument.strikePrice !== null, "Invalid contract strike."));
export type FnoInstrument = z.infer<typeof fnoInstrumentSchema>;

export const instrumentSearchSchema = z.object({
  segment: z.literal("FNO").default("FNO"),
  q: z.string().trim().toUpperCase().min(2).max(50).regex(/^[A-Z0-9&._ -]+$/),
  exchange: z.enum(["NSE", "BSE"]).default("NSE"),
  type: z.enum(["ALL", "FUT", "CE", "PE"]).default("ALL"),
  expiry: z.iso.date().optional(),
  strike: z.coerce.number().finite().positive().optional(),
  page: z.coerce.number().int().positive().default(1),
});
export const cashInstrumentSchema = z.object({
  exchange: z.enum(["NSE", "BSE"]),
  tradingSymbol: stockSymbolSchema,
  brokerSymbol: z.string().min(1).max(120),
  name: z.string().trim().min(1).nullable(),
});
export type CashInstrument = z.infer<typeof cashInstrumentSchema>;
export const cashInstrumentSearchSchema = z.object({
  segment: z.literal("CASH"),
  q: z.string().trim().toUpperCase().min(2).max(100),
  exchange: z.enum(["NSE", "BSE"]).default("NSE"),
  page: z.coerce.number().int().positive().default(1),
});
export const cashInstrumentSearchResponseSchema = z.object({
  segment: z.literal("CASH"),
  q: z.string(),
  exchange: z.enum(["NSE", "BSE"]),
  instruments: z.array(cashInstrumentSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.literal(30),
  hasMore: z.boolean(),
});
export const instrumentSearchResponseSchema = z.object({
  instruments: z.array(fnoInstrumentSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.literal(30),
  hasMore: z.boolean(),
});
