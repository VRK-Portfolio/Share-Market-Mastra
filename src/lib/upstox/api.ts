import { z } from "zod";
import { upstoxJson } from "./client.ts";
import { getFeedInstrument } from "./instruments.ts";
import { historicalRequests } from "./historical-requests.ts";
import type { Interval } from "../market/types.ts";
import { timestampSchema } from "./market-schemas.ts";

const finite = z.number().finite();
const nonnegative = finite.nonnegative();
export class UpstoxDataError extends Error {
  readonly stage: "quote" | "candles" | "analysis";
  readonly validation: z.ZodError;
  constructor(stage: "quote" | "candles" | "analysis", validation: z.ZodError) {
    super(`Upstox returned invalid ${stage} data.`);
    this.stage = stage;
    this.validation = validation;
  }
}
const quoteSchema = z.object({
  instrument_token: z.string().min(1),
  last_price: nonnegative,
  net_change: finite,
  ohlc: z.object({ open: nonnegative, high: nonnegative, low: nonnegative, close: nonnegative }),
  volume: nonnegative.nullish(),
  last_trade_time: z.union([z.string().regex(/^\d+$/).transform(Number), nonnegative.int()])
    .pipe(nonnegative.safe().int().max(8_640_000_000_000_000)).nullish(),
  oi: nonnegative.nullish(),
  depth: z.object({
    buy: z.array(z.object({ price: nonnegative, quantity: nonnegative.int() })).max(50),
    sell: z.array(z.object({ price: nonnegative, quantity: nonnegative.int() })).max(50),
  }).nullish(),
});
export function normalizeUpstoxQuote(body: unknown, instrumentKey: string) {
  const quotes = z.object({ status: z.literal("success"), data: z.record(z.string(), quoteSchema) }).parse(body);
  const matches = Object.values(quotes.data).filter(item => item.instrument_token === instrumentKey);
  if (matches.length !== 1) throw new Error("Upstox quote does not uniquely match the requested instrument.");
  const quote = matches[0];
  return { status: "SUCCESS" as const, payload: {
    last_price: quote.last_price, day_change: quote.net_change,
    day_change_perc: quote.ohlc.close > 0 ? quote.net_change / quote.ohlc.close * 100 : null,
    ohlc: quote.ohlc, volume: quote.volume ?? null,
    last_trade_time: quote.last_trade_time ?? null, open_interest: quote.oi ?? null,
    oi_day_change: null, implied_volatility: null,
    ...(quote.depth ? { depth: quote.depth } : {}),
  } };
}

export async function loadQuote(token: string, selection: {
  symbol: string; exchange: "NSE" | "BSE"; segment: "CASH" | "FNO";
}, signal: AbortSignal) {
  const instrument = await getFeedInstrument(selection.symbol, selection.exchange, selection.segment, signal);
  if (!instrument) throw new Error("No current Upstox instrument matches this quote selection.");
  const url = new URL("https://api.upstox.com/v2/market-quote/quotes");
  url.searchParams.set("instrument_key", instrument.instrumentKey);
  const body = await upstoxJson(url, token, "quote", signal);
  try { return normalizeUpstoxQuote(body, instrument.instrumentKey); }
  catch (error) { if (error instanceof z.ZodError) throw new UpstoxDataError("quote", error); throw error; }
}

const istDate = (time: number) => new Date(time + 330 * 60_000).toISOString().slice(0, 10);
export async function loadCandles(token: string, instrumentKey: string, interval: Interval,
  start: number, end: number, signal: AbortSignal) {
  if (!/^(?:NSE|BSE)_(?:EQ|FO|INDEX)\|[^|]+$/.test(instrumentKey) ||
    !Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new Error("Valid Upstox instrument and historical range are required.");
  const [unit, size] = interval === "15minute" ? ["minutes", "15"] : interval === "1hour" ? ["hours", "1"] : ["days", "1"];
  const base = `https://api.upstox.com/v3/historical-candle/${encodeURIComponent(instrumentKey)}/${unit}/${size}`;
  const fetchCandles = async (url: URL) => {
    const body = await historicalRequests.run(token, signal, () => upstoxJson(url, token, "historical candles", signal));
    try {
      return z.object({ status: z.literal("success"), data: z.object({ candles: z.array(z.array(z.unknown()).min(6)) }) }).parse(body).data.candles;
    } catch (error) {
      if (error instanceof z.ZodError) throw new UpstoxDataError("candles", error);
      throw error;
    }
  };
  // Upstox separates today's intraday bars from historical candles.
  const today = istDate(Date.now());
  const historicalEnd = interval === "1day" ? istDate(end)
    : istDate(end) >= today ? istDate(Date.now() - 86_400_000) : istDate(end);
  const history = istDate(start) <= historicalEnd
    ? await fetchCandles(new URL(`${base}/${historicalEnd}/${istDate(start)}`)) : [];
  const intraday = interval !== "1day" && istDate(start) <= today && istDate(end) >= today
    ? await fetchCandles(new URL(`https://api.upstox.com/v3/historical-candle/intraday/${encodeURIComponent(instrumentKey)}/${unit}/${size}`)) : [];
  const combined = [...history, ...intraday].filter((row, index) => {
    const parsed = timestampSchema.safeParse(row[0]);
    if (!parsed.success) throw new UpstoxDataError("candles", new z.ZodError(parsed.error.issues.map(issue =>
      ({ ...issue, path: ["payload", "candles", index, 0] }))));
    const time = parsed.data * 1000;
    return time >= start && time <= end;
  });
  return { status: "SUCCESS" as const, payload: { candles: combined } };
}

export async function loadProfile(token: string, signal: AbortSignal) {
  return z.object({ status: z.literal("success"), data: z.object({
    user_id: z.string().trim().min(1).max(200), is_active: z.boolean(),
  }) }).parse(await upstoxJson(new URL("https://api.upstox.com/v2/user/profile"), token, "account verification", signal));
}

export async function loadPortfolio(token: string, resource: "holdings" | "positions", signal: AbortSignal) {
  const url = new URL(`https://api.upstox.com/v2/portfolio/${resource === "holdings" ? "long-term-holdings" : "short-term-positions"}`);
  const body = z.object({ status: z.literal("success"), data: z.array(z.record(z.string(), z.unknown())) })
    .parse(await upstoxJson(url, token, resource, signal));
  const holding = z.object({
    isin: z.string().min(1), trading_symbol: z.string().min(1), quantity: finite,
    average_price: finite, cnc_used_quantity: nonnegative.int(),
  });
  const position = z.object({
    trading_symbol: z.string().min(1), instrument_token: z.string().min(1), exchange: z.string().min(1),
    product: z.enum(["I", "D", "CO", "MTF"]), quantity: finite, average_price: finite.nullable(),
    buy_price: finite, sell_price: finite, realised: finite,
  });
  if (resource === "holdings") return { status: "SUCCESS" as const, payload: { holdings: body.data.map(item => {
    const row = holding.parse(item);
    return { ...row, available_quantity: Math.max(0, row.quantity - row.cnc_used_quantity) };
  }) } };
  return { status: "SUCCESS" as const, payload: { positions: body.data.map(item => {
    const row = position.parse(item);
    const segment = /^(?:NSE|BSE)_FO\|/.test(row.instrument_token) ? "FNO" : "CASH";
    const exchange = row.exchange === "NFO" ? "NSE" : row.exchange === "BFO" ? "BSE" : row.exchange;
    return {
      trading_symbol: row.trading_symbol.toUpperCase(), exchange, segment, quantity: row.quantity,
      product: row.product === "I" ? "MIS" : row.product === "D" ? segment === "FNO" ? "NRML" : "CNC" : row.product,
      net_price: row.average_price ?? (row.quantity < 0 ? row.sell_price : row.buy_price),
      realised_pnl: row.realised,
    };
  }) } };
}
