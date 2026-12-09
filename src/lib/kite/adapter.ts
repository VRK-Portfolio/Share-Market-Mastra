import { z } from "zod";
import { kiteJson, kiteTimestamp } from "./http.ts";
import { downloadKiteCatalog } from "./catalog.ts";
import { getKiteInstrument } from "../broker/instruments.ts";
import { kiteQuote } from "./quotes.ts";

const number = z.number().finite();
const quoteSchema = z.object({
  last_price: number.nonnegative(), ohlc: z.object({ open: number, high: number, low: number, close: number }),
  volume: number.nullish(), last_trade_time: z.string().nullish(), timestamp: z.string().nullish(),
  oi: number.nullish(),
  depth: z.object({ buy: z.array(z.object({ price: number, quantity: number })), sell: z.array(z.object({ price: number, quantity: number })) }).optional(),
});
const positionSchema = z.object({
  tradingsymbol: z.string(), exchange: z.string(), product: z.string(), quantity: number,
  average_price: number, realised: number,
});
export function normalizeKiteQuote(raw: unknown) {
  const quote = quoteSchema.parse(raw);
  const change = quote.last_price - quote.ohlc.close;
  return { status: "SUCCESS", payload: {
    last_price: quote.last_price, day_change: change, day_change_perc: quote.ohlc.close > 0 ? change / quote.ohlc.close * 100 : 0,
    ohlc: quote.ohlc, volume: quote.volume ?? null,
    last_trade_time: quote.last_trade_time ? kiteTimestamp(quote.last_trade_time) : null,
    quote_time: quote.timestamp ? kiteTimestamp(quote.timestamp) : null,
    open_interest: quote.oi ?? null, oi_day_change: null, implied_volatility: null,
    ...(quote.depth ? { depth: quote.depth } : {}),
  } };
}
export function normalizeKiteHoldings(raw: unknown) {
  const holdings = z.array(z.object({
    tradingsymbol: z.string(), exchange: z.string(), isin: z.string(), quantity: number,
    used_quantity: number, average_price: number,
  })).parse(raw);
  return { status: "SUCCESS", payload: { holdings: holdings.map(row => ({
    isin: row.isin, trading_symbol: row.tradingsymbol, exchange: row.exchange,
    quantity: row.quantity, average_price: row.average_price, sellable_quantity: Math.max(0, row.quantity - row.used_quantity),
  })) } };
}
export function normalizeKitePositions(raw: unknown, segment: string | null) {
  const data = z.object({ net: z.array(positionSchema) }).parse(raw);
  return { status: "SUCCESS", payload: { positions: data.net.flatMap(row => {
    if (!["NSE", "BSE", "NFO", "BFO"].includes(row.exchange)) return [];
    const market = ["NFO", "BFO"].includes(row.exchange) ? "FNO" : "CASH";
    if (segment && market !== segment) return [];
    return [{ trading_symbol: row.tradingsymbol, exchange: row.exchange === "NFO" ? "NSE" : row.exchange === "BFO" ? "BSE" : row.exchange,
      segment: market, product: row.product, quantity: row.quantity, net_price: row.average_price, realised_pnl: row.realised }];
  }) } };
}

// Keep the existing normalized contracts so verdicts, paper ledgers and UI calculations do not change.
export const kiteAdapter = {
  catalog: downloadKiteCatalog,
  async read(url: URL, token: string, signal: AbortSignal): Promise<unknown> {
    const p = url.searchParams;
    switch (url.pathname) {
      case "/profile": {
        const data = z.object({ user_id: z.string().min(1) }).parse(await kiteJson("/user/profile", token, signal));
        return { status: "SUCCESS", payload: { vendor_user_id: data.user_id } };
      }
      case "/holdings": return normalizeKiteHoldings(await kiteJson("/portfolio/holdings", token, signal));
      case "/positions": return normalizeKitePositions(await kiteJson("/portfolio/positions", token, signal), p.get("segment"));
      case "/funds": {
        const data = z.object({ available: z.object({ live_balance: number }) }).parse(await kiteJson("/user/margins/equity", token, signal));
        return { status: "SUCCESS", payload: { clear_cash: data.available.live_balance } };
      }
      case "/quotes": {
        const instrument = await getKiteInstrument(p.get("trading_symbol") ?? "", p.get("exchange") ?? "NSE", p.get("segment") ?? "CASH", signal, token);
        const key = `${instrument.kite_exchange}:${instrument.kite_symbol}`;
        return normalizeKiteQuote(await kiteQuote(key, token, signal));
      }
      case "/candles": {
        const symbol = p.get("broker_symbol") ?? "";
        const exchange = p.get("exchange") ?? "NSE";
        const instrument = await getKiteInstrument(symbol.startsWith(`${exchange}-`) ? symbol.slice(exchange.length + 1) : symbol,
          exchange, p.get("segment") ?? "CASH", signal, token);
        const interval = { "15minute": "15minute", "1hour": "60minute", "1day": "day" }[p.get("candle_interval") ?? ""];
        if (!interval) throw new Error("Unsupported Kite candle interval.");
        const date = (key: string) => {
          const value = Number(p.get(key));
          if (!Number.isFinite(value) || value <= 0) throw new Error("Invalid historical range.");
          return new Date(value * 1000 + 330 * 60_000).toISOString().slice(0, 19).replace("T", " ");
        };
        const params = new URLSearchParams({ from: date("start_time"), to: date("end_time"), oi: "1", continuous: "0" });
        const data = z.object({ candles: z.array(z.tuple([z.string()]).rest(z.unknown())) }).parse(
          await kiteJson(`/instruments/historical/${instrument.exchange_token}/${interval}?${params}`, token, signal));
        return { status: "SUCCESS", payload: { candles: data.candles.map(([time, ...values]) => [kiteTimestamp(time) / 1000, ...values]) } };
      }
      default: throw new Error("Unsupported broker resource.");
    }
  },
};
