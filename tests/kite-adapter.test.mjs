import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { kiteAdapter, normalizeKiteHoldings, normalizeKitePositions, normalizeKiteQuote } from "../src/lib/kite/adapter.ts";
import { downloadKiteCatalog, normalizeKiteCatalog } from "../src/lib/kite/catalog.ts";
import { kiteJson } from "../src/lib/kite/http.ts";
import { brokerFnoQuoteSchema, brokerFnoCandleHistorySchema } from "../src/lib/broker/market-schemas.ts";
import { kiteCsv, kiteQuote } from "./helpers/kite-fixtures.mjs";
import { GET as authorizeFeed } from "../src/app/api/kite/stream/route.ts";
import { sessionCookie } from "../src/lib/broker/session.ts";
import { GET as indexBenchmark } from "../src/app/api/kite/benchmark/route.ts";

const names = ["KITE_API_KEY", "KITE_API_SECRET", "KITE_SESSION_SECRET"];
const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
let now = Date.parse("2026-11-17T11:30:00+05:30");
beforeEach(t => {
  now += 3_600_001;
  t.mock.method(Date, "now", () => now);
  process.env.KITE_API_KEY = "test-key";
  process.env.KITE_API_SECRET = "test-secret-private";
  process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex");
  t.mock.method(console, "error", () => {});
});
afterEach(() => { for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
const legacyUrl = (path, params) => new URL(`https://broker.internal${path}?${new URLSearchParams(params)}`);
test("Kite master normalizes NSE/NFO/BFO, index aliases, lot sizes and stable symbol IDs without estimating contracts", () => {
  const rows = normalizeKiteCatalog(kiteCsv);
  assert.equal(rows.find(row => row.trading_symbol === "NIFTY").instrument_type, "IDX");
  const option = rows.find(row => row.instrument_type === "CE");
  assert.equal(option.exchange, "NSE");
  assert.equal(option.kite_exchange, "NFO");
  assert.equal(option.exchange_token, "10258");
  assert.equal(option.lot_size, "65");
  assert.equal(rows.find(row => row.kite_exchange === "BFO").exchange, "BSE");
  assert.throws(() => normalizeKiteCatalog("bad,csv\n1,2"));
});
test("Kite quote normalization preserves rupees, IST last-trade timestamps, depth and OI, never invents IV", () => {
  const quote = brokerFnoQuoteSchema.parse(normalizeKiteQuote(kiteQuote(now, { last_trade_time: "2026-11-17 11:30:00" })));
  assert.equal(quote.price, 100);
  assert.equal(quote.lastTradeTime, Date.parse("2026-11-17T11:30:00+05:30"));
  assert.equal(quote.change, 5);
  assert.equal(quote.openInterest, 650);
  assert.equal(quote.impliedVolatility, null);
  assert.equal(quote.depth.buy[0].price, 99.95);
  assert.equal(brokerFnoQuoteSchema.parse(normalizeKiteQuote(kiteQuote(now, { last_trade_time: null }))).lastTradeTime, null);
  assert.throws(() => normalizeKiteQuote(kiteQuote(now, { last_price: "100" })));
});
test("exchange quote timestamps remain separate when an index has no last-trade time", () => {
  const raw = kiteQuote(now, { last_trade_time: null, timestamp: "2026-11-17 11:30:00" });
  const quote = brokerFnoQuoteSchema.parse(normalizeKiteQuote(raw));
  assert.equal(quote.lastTradeTime, null);
  assert.equal(quote.quoteTime, Date.parse("2026-11-17T11:30:00+05:30"));
});
test("all header benchmarks load with quote timestamps even when the BSE catalogue contains ratio indices", async t => {
  const csv = `${kiteCsv}\n${[
    "260361,1007,NIFTY BANK,NIFTY BANK,0,,0,0,1,EQ,INDICES,NSE",
    "265,1008,SENSEX,SENSEX,0,,0,0,0,EQ,INDICES,BSE",
    "521,1009,BSE SENSEX SIXTY65:35,BSE SENSEX SIXTY65:35,0,,0,0,0,EQ,INDICES,BSE",
    "777,1010,BSE LGMD 60:40 ST DIV 50,BSE LGMD 60:40 ST DIV 50,0,,0,0,0,EQ,INDICES,BSE",
  ].join("\n")}`;
  const requests = [];
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    if (url.pathname === "/instruments") return new Response(csv);
    assert.equal(url.pathname, "/quote");
    const keys = url.searchParams.getAll("i");
    requests.push(...keys);
    return Response.json({ status: "success", data: Object.fromEntries(keys.map(key =>
      [key, kiteQuote(now, { last_trade_time: null, timestamp: new Date(now).toISOString() })])) });
  });
  const cookie = sessionCookie("private-token").split(";")[0];
  for (const [exchange, symbol] of [["NSE", "NIFTY"], ["NSE", "BANKNIFTY"], ["BSE", "SENSEX"]]) {
    const response = await indexBenchmark(new Request(`https://terminal.test/api/kite/benchmark?${new URLSearchParams({ exchange, symbol })}`,
      { headers: { cookie } }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.symbol, symbol);
    assert.equal(body.quoteTime, now);
    assert.equal(body.lastTradeTime, null);
  }
  const list = await indexBenchmark(new Request("https://terminal.test/api/kite/benchmark?exchange=BSE", { headers: { cookie } }));
  assert.equal(list.status, 200);
  assert.ok((await list.json()).indices.some(item => item.tradingSymbol === "BSESENSEXSIXTY65-35"));
  const ratio = await indexBenchmark(new Request("https://terminal.test/api/kite/benchmark?exchange=BSE&symbol=BSELGMD60-40STDIV50", { headers: { cookie } }));
  assert.equal(ratio.status, 200);
  assert.deepEqual(requests, ["NSE:NIFTY 50", "NSE:NIFTY BANK", "BSE:SENSEX", "BSE:BSE LGMD 60:40 ST DIV 50"]);
});
test("HTTP adapter uses only Kite endpoints with official headers and maps historical intervals and timezone offsets", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    requests.push({ url, init });
    assert.equal(url.origin, "https://api.kite.trade");
    assert.equal(init.headers.Authorization, "token test-key:private-token");
    assert.equal(init.headers["X-Kite-Version"], "3");
    assert.equal(init.cache, "no-store");
    if (url.pathname === "/instruments") return new Response(kiteCsv);
    if (url.pathname === "/quote") {
      assert.equal(url.searchParams.get("i"), "NFO:NIFTY99NOVFUT");
      return Response.json({ status: "success", data: { "NFO:NIFTY99NOVFUT": kiteQuote(now) } });
    }
    assert.equal(url.pathname, "/instruments/historical/10002/60minute");
    assert.equal(url.searchParams.get("oi"), "1");
    assert.match(url.searchParams.get("from"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    return Response.json({ status: "success", data: { candles: [["2026-11-17T09:15:00+0530", 99, 102, 98, 100, 1000, 650]] } });
  });
  const signal = AbortSignal.timeout(10_000);
  await kiteAdapter.read(legacyUrl("/quotes", { trading_symbol: "NIFTY99NOVFUT", exchange: "NSE", segment: "FNO" }), "private-token", signal);
  const history = await kiteAdapter.read(legacyUrl("/candles", { broker_symbol: "NSE-NIFTY99NOVFUT", exchange: "NSE", segment: "FNO", candle_interval: "1hour", start_time: String(now / 1000 - 86400), end_time: String(now / 1000) }), "private-token", signal);
  assert.equal(brokerFnoCandleHistorySchema.parse(history).candles[0].time, Date.parse("2026-11-17T09:15:00+05:30") / 1000);
  assert.equal(requests.filter(item => item.url.pathname === "/instruments").length, 1);
});
test("holdings and net positions retain quantities, partial exits, short signs, product and exchange mapping", () => {
  const holdings = normalizeKiteHoldings([{ tradingsymbol: "RELIANCE", exchange: "NSE", isin: "ISIN", quantity: 10, used_quantity: 3, average_price: 90 }]);
  assert.equal(holdings.payload.holdings[0].quantity, 10);
  assert.equal(holdings.payload.holdings[0].sellable_quantity, 7);
  const rows = [
    { tradingsymbol: "NIFTY99NOVFUT", exchange: "NFO", product: "NRML", quantity: -65, average_price: 100, realised: -25 },
    { tradingsymbol: "RELIANCE", exchange: "NSE", product: "MIS", quantity: 0, average_price: 0, realised: 5 },
  ];
  assert.equal(normalizeKitePositions({ net: rows, day: rows }, null).payload.positions.length, 2);
  const positions = normalizeKitePositions({ net: rows }, "FNO").payload.positions;
  assert.equal(positions.length, 1);
  assert.equal(positions[0].exchange, "NSE");
  assert.equal(positions[0].quantity, -65);
  assert.equal(positions[0].realised_pnl, -25);
});
test("funds preserves actual available live balance including zero/negative and fails on malformed values", async t => {
  const upstream = t.mock.method(globalThis, "fetch");
  for (const value of [0, -25, 100.75]) {
    upstream.mock.mockImplementation(async url => {
      assert.equal(new URL(url).pathname, "/user/margins/equity");
      return Response.json({ status: "success", data: { available: { live_balance: value, cash: 9999 } } });
    });
    assert.equal((await kiteAdapter.read(legacyUrl("/funds", {}), "private-token", AbortSignal.timeout(1000))).payload.clear_cash, value);
  }
  upstream.mock.mockImplementation(async () => Response.json({ status: "success", data: { available: { cash: 9999 } } }));
  await assert.rejects(() => kiteAdapter.read(legacyUrl("/funds", {}), "private-token", AbortSignal.timeout(1000)));
});
test("Kite errors retain authorization/rate status and redact server secrets and tokens", async t => {
  const upstream = t.mock.method(globalThis, "fetch");
  for (const [status, error_type, expected] of [[403, "TokenException", 401], [403, "PermissionException", 403], [429, "GeneralException", 429]]) {
    upstream.mock.mockImplementation(async () => Response.json({ status: "error", error_type, message: "private-token test-secret-private test-key" }, { status }));
    await assert.rejects(() => kiteJson("/user/profile", "private-token", AbortSignal.timeout(1000)), error =>
      error.status === expected && !error.message.includes("private-token") && !error.message.includes("test-secret-private") && !error.message.includes("test-key"));
  }
  upstream.mock.mockImplementation(async () => Response.json({ status: "error", message: "Too many requests" }, { status: 429, headers: { "Retry-After": "7" } }));
  await assert.rejects(() => kiteJson("/user/profile", "private-token", AbortSignal.timeout(1000)), error =>
    error.status === 429 && error.retryAfterSeconds === 7 && /rate limit/.test(error.message));
});
test("authenticated CSV download distinguishes denied permissions from expired tokens without retrying", async t => {
  const upstream = t.mock.method(globalThis, "fetch");
  for (const [type, status] of [["PermissionException", 403], ["TokenException", 401]]) {
    upstream.mock.mockImplementation(async () => Response.json({
      status: "error", error_type: type, message: "private-token test-secret-private",
    }, { status: 403 }));
    await assert.rejects(() => downloadKiteCatalog("private-token", AbortSignal.timeout(1000)), error =>
      error.status === status && !error.message.includes("private-token") && !error.message.includes("test-secret-private"));
  }
  assert.equal(upstream.mock.callCount(), 2);
});
test("stream bootstrap requires same-origin broker session, returns only requested identities and never starts a server worker", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    if (url.pathname === "/instruments") return new Response(kiteCsv);
    assert.equal(url.pathname, "/user/profile");
    return Response.json({ status: "success", data: { user_id: "AB1234" } });
  });
  const url = "https://terminal.test/api/kite/stream?symbol=RELIANCE";
  assert.equal((await authorizeFeed(new Request(url))).status, 401);
  const cookie = sessionCookie("private-token").split(";")[0];
  assert.equal((await authorizeFeed(new Request(url, { headers: { cookie, origin: "https://other.test" } }))).status, 403);
  const response = await authorizeFeed(new Request(url, { headers: { cookie } }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store, private/);
  const body = await response.json();
  assert.equal(body.accessToken, "private-token");
  assert.equal(body.instruments[0].exchangeToken, "256265");
  assert.ok(!JSON.stringify(body).includes("test-secret-private"));
  assert.ok(upstream.mock.calls.every(call => new URL(call.arguments[0]).hostname === "api.kite.trade"));
});
