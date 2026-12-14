import { z } from "zod";
import { stockSymbolSchema } from "./instrument-schemas.ts";

export const orderInstrumentSchema = z.object({
  symbol: stockSymbolSchema, exchange: z.enum(["NSE", "BSE"]), segment: z.enum(["CASH", "FNO"]),
  instrumentType: z.enum(["EQ", "FUT", "CE", "PE"]),
  lotSize: z.number().int().positive(), tickSize: z.number().finite().positive(),
  expiry: z.iso.date().nullable(),
}).refine((value) => value.segment === "CASH" ? value.instrumentType === "EQ" && value.expiry === null
  : value.instrumentType !== "EQ" && value.expiry !== null, "Order metadata must match its market segment.");

export function onTickSize(price: number, tickSize: number) {
  const ticks = price / tickSize;
  return Math.abs(ticks - Math.round(ticks)) < 1e-7;
}
