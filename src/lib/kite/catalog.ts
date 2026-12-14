import { parse } from "csv-parse/sync";
import { z } from "zod";
import { kiteHeaders, kiteApiError } from "./http.ts";

const rowSchema = z.object({
  instrument_token: z.string().regex(/^\d+$/), tradingsymbol: z.string().min(1), name: z.string(),
  expiry: z.string(), strike: z.string(), tick_size: z.string(), lot_size: z.string(),
  instrument_type: z.string(), segment: z.string(), exchange: z.string(),
});
const aliases: Record<string, string> = {
  "NIFTY 50": "NIFTY", "NIFTY BANK": "BANKNIFTY", "NIFTY FIN SERVICE": "FINNIFTY",
  "NIFTY MID SELECT": "NIFTYMIDSELECT", "NIFTY NEXT 50": "NIFTYJR",
};
export function normalizeKiteCatalog(csv: string): Record<string, string>[] {
  const rows = z.array(rowSchema).parse(parse(csv, { columns: true, bom: true, skip_empty_lines: true, trim: true }));
  return rows.filter(row => ["NSE", "BSE", "NFO", "BFO"].includes(row.exchange) &&
    (["EQ", "FUT", "CE", "PE"].includes(row.instrument_type) || row.segment === "INDICES"))
    .map(row => {
      const derivative = row.exchange === "NFO" || row.exchange === "BFO";
      const exchange = row.exchange === "NFO" ? "NSE" : row.exchange === "BFO" ? "BSE" : row.exchange;
      const index = row.segment === "INDICES";
      const symbol = index ? aliases[row.tradingsymbol] ?? row.tradingsymbol.replace(/\s+/g, "").replace(/:/g, "-") : row.tradingsymbol;
      return {
        exchange, segment: derivative ? "FNO" : "CASH", trading_symbol: symbol,
        broker_symbol: `${exchange}-${symbol}`, underlying_symbol: derivative ? row.name : "",
        instrument_type: index ? "IDX" : row.instrument_type,
        expiry_date: row.expiry, strike_price: row.strike,
        lot_size: row.lot_size, tick_size: row.tick_size,
        name: row.name || row.tradingsymbol, exchange_token: row.instrument_token,
        kite_exchange: row.exchange, kite_symbol: row.tradingsymbol,
      };
    });
}
export async function downloadKiteCatalog(token: string, signal: AbortSignal) {
  const response = await fetch(new URL("https://api.kite.trade/instruments"), { headers: kiteHeaders(token), signal, cache: "no-store" });
  if (!response.ok) {
    let body: unknown;
    try { body = await response.json(); } catch { throw kiteApiError(response, undefined, token); }
    throw kiteApiError(response, body, token);
  }
  return normalizeKiteCatalog(await response.text());
}
