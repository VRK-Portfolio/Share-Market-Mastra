import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCandles, loadPortfolio, normalizeUpstoxQuote, UpstoxDataError } from "../src/lib/upstox/api.ts";
import { parseUpstoxInstruments } from "../src/lib/upstox/instruments.ts";
import { historicalRequests } from "../src/lib/upstox/historical-requests.ts";
import { upstoxCandlesSchema, upstoxQuoteSchema } from "../src/lib/upstox/market-schemas.ts";

const equityKey = "NSE_EQ|INE002A01018";
const quote = { instrument_token: equityKey, last_price: 101, net_change: 1,
  ohlc: { open: 100, high: 102, low: 99, close: 100 }, last_trade_time: "1794891600000", oi: 123 };
test("quotes match instrument_token, not Upstox dictionary labels, and preserve unavailable percentages", () => {
  const normalized = normalizeUpstoxQuote({ status: "success", data: { "NSE_EQ:RELIANCE": quote } }, equityKey);
  assert.equal(normalized.payload.day_change_perc, 1);
  assert.equal(normalized.payload.last_trade_time, Number(quote.last_trade_time));
  assert.equal(normalized.payload.open_interest, 123);
  assert.equal(normalized.payload.implied_volatility, null);
  assert.throws(() => normalizeUpstoxQuote({ status: "success", data: { "NSE_EQ:RELIANCE": quote } }, "NSE_EQ|other"));
  const unavailable = normalizeUpstoxQuote({ status: "success", data: { label: { ...quote, ohlc: { ...quote.ohlc, close: 0 } } } }, equityKey);
  assert.equal(upstoxQuoteSchema.parse(unavailable).changePercent, null);
});
test("JSON catalog maps exact option keys, spaced symbols, tick paise and index aliases", () => {
  const index = { segment: "NSE_INDEX", exchange: "NSE", instrument_key: "NSE_INDEX|Nifty 50",
    exchange_token: "26000", trading_symbol: "Nifty 50", instrument_type: "INDEX", name: "Nifty 50" };
  const option = { segment: "NSE_FO", exchange: "NSE", instrument_key: "NSE_FO|12345",
    exchange_token: "12345", trading_symbol: "NIFTY 25000 CE 24 DEC 26", instrument_type: "CE",
    underlying_symbol: "NIFTY", underlying_key: index.instrument_key, expiry: Date.parse("2026-12-24T15:30:00+05:30"),
    strike_price: 25000, lot_size: 65, tick_size: 5 };
  const catalog = parseUpstoxInstruments([index, option, { segment: "MCX_FO" }]);
  assert.equal(catalog.records.length, 2);
  assert.equal(catalog.instruments[0].instrumentKey, option.instrument_key);
  assert.equal(catalog.instruments[0].tradingSymbol, option.trading_symbol);
  assert.equal(catalog.instruments[0].tickSize, 0.05);
  assert.equal(catalog.records[0].trading_symbol, "NIFTY");
  assert.throws(() => parseUpstoxInstruments([{ ...option, instrument_key: equityKey }]));
});
test("V3 historical and current-day bars are merged using IST and bounded to the requested range", async t => {
  const now = Date.parse("2026-11-17T11:00:00+05:30");
  t.mock.method(Date, "now", () => now);
  t.mock.method(historicalRequests, "run", async (_token, _signal, callback) => callback());
  const upstream = t.mock.method(globalThis, "fetch", async url => Response.json({
    status: "success", data: { candles: url.pathname.includes("/intraday/")
      ? [["2026-11-17T10:45:00+05:30", 100, 102, 99, 101, 10], ["2026-11-17T12:00:00+05:30", 100, 102, 99, 101, 10]]
      : [["2026-11-16 15:15:00", 99, 101, 98, 100, 10]] },
  }));
  const result = await loadCandles("synthetic-token", equityKey, "15minute", now - 86400_000, now, new AbortController().signal);
  const candles = upstoxCandlesSchema.parse(result);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].time, Date.parse("2026-11-16T15:15:00+05:30") / 1000);
  assert.ok(String(upstream.mock.calls[0].arguments[0]).endsWith("/minutes/15/2026-11-16/2026-11-16"));
  assert.ok(String(upstream.mock.calls[1].arguments[0]).includes("/intraday/NSE_EQ%7CINE002A01018/minutes/15"));
});
test("invalid upstream timestamps are classified as candle validation failures", async t => {
  t.mock.method(historicalRequests, "run", async (_token, _signal, callback) => callback());
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "success", data: { candles: [["invalid", 1, 2, 1, 2, 10]] } }));
  await assert.rejects(loadCandles("synthetic-token", equityKey, "1day", Date.now() - 86400_000, Date.now(), new AbortController().signal),
    error => error instanceof UpstoxDataError && error.stage === "candles");
});
test("portfolio maps I/D products, FNO exchanges and blocked holdings without inventing average prices", async t => {
  t.mock.method(globalThis, "fetch", async url => Response.json({ status: "success", data: url.pathname.includes("long-term")
    ? [{ isin: "INE002A01018", trading_symbol: "RELIANCE", quantity: 10, cnc_used_quantity: 4, average_price: 100 }]
    : [{ trading_symbol: "NIFTY FUT 24 DEC 26", instrument_token: "NSE_FO|12345", exchange: "NFO", product: "D",
      quantity: -65, average_price: null, buy_price: 0, sell_price: 25000, realised: -50 }] }));
  assert.equal((await loadPortfolio("synthetic-token", "holdings", new AbortController().signal)).payload.holdings[0].available_quantity, 6);
  const position = (await loadPortfolio("synthetic-token", "positions", new AbortController().signal)).payload.positions[0];
  assert.equal(position.product, "NRML");
  assert.equal(position.exchange, "NSE");
  assert.equal(position.net_price, 25000);
  assert.equal(position.quantity, -65);
});
