import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { GET } from "../src/app/api/kite/option-opportunities/route.ts";
import { kiteAdapter } from "../src/lib/kite/adapter.ts";
import { BrokerHttpError } from "../src/lib/broker/client.ts";
import { sessionCookie } from "../src/lib/broker/session.ts";
import { blackScholes } from "../src/lib/market/option-analytics.ts";

const originalSecret = process.env.KITE_SESSION_SECRET;
let now = Date.parse("2026-11-17T10:00:00+05:30");
beforeEach(t => {
  now += 3_600_001;
  t.mock.method(Date, "now", () => now);
  process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex");
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.KITE_SESSION_SECRET;
  else process.env.KITE_SESSION_SECRET = originalSecret;
});

const query = "exchange=NSE&underlying=NIFTY&targetPercent=25&stopPercent=15&ratePercent=6&dividendPercent=0";
const request = (params = query) => new Request(`http://localhost/api/kite/option-opportunities?${params}`, {
  headers: { cookie: sessionCookie("test-opportunities-token") },
});
function catalog() {
  return [
    { exchange: "NSE", trading_symbol: "NIFTY", broker_symbol: "NSE-NIFTY", underlying_symbol: "NIFTY",
      segment: "CASH", instrument_type: "IDX", name: "Nifty 50" },
    ...["CE", "PE", "FUT"].flatMap(type => [80, 90, 100, 110, 120].flatMap(strike =>
      ["2026-11-23", "2026-12-01", "2026-11-16"].map(expiry => ({
        exchange: "NSE", trading_symbol: `NIFTY-${expiry}-${strike}-${type}`,
        broker_symbol: `NSE-NIFTY-${expiry}-${strike}-${type}`, underlying_symbol: "NIFTY",
        segment: "FNO", instrument_type: type, expiry_date: expiry, strike_price: String(strike),
        lot_size: "65", tick_size: "0.05",
      })))),
  ];
}
function mockQuotes(t, change = () => ({})) {
  const seen = [];
  t.mock.method(kiteAdapter, "catalog", async () => catalog());
  t.mock.method(kiteAdapter, "read", async input => {
    const url = new URL(input);
    seen.push(url);
    const symbol = url.searchParams.get("trading_symbol");
    const option = catalog().find(item => item.trading_symbol === symbol && item.segment === "FNO");
    const price = option ? blackScholes({
      type: option.instrument_type, strike: Number(option.strike_price), spot: 100,
      years: (Date.parse(`${option.expiry_date}T15:30:00+05:30`) - now) / (365 * 86400_000),
      volatility: 0.35, rate: 0.06, dividend: 0,
    }).price : 100;
    return { status: "SUCCESS", payload: {
      last_price: price, day_change: 0, day_change_perc: 0, last_trade_time: now,
      ohlc: { open: price, high: price, low: price, close: price }, ...change(url),
    } };
  });
  return seen;
}

test("opportunity route rejects unauthenticated and invalid requests before broker access", async t => {
  const broker = t.mock.method(kiteAdapter, "catalog", async () => { throw new Error("Unexpected broker access"); });
  assert.equal((await GET(new Request(`http://localhost/api/kite/option-opportunities?${query}`))).status, 401);
  for (const params of [query.replace("NSE", "INVALID"), query.replace("targetPercent=25", "targetPercent=0"),
    query.replace("stopPercent=15", "stopPercent=100"), query.replace("underlying=NIFTY", "underlying=bad%20symbol")]) {
    assert.equal((await GET(request(params))).status, 400);
  }
  assert.equal(broker.mock.callCount(), 0);
});

test("scan returns only three nearest strikes per CE/PE side at the nearest live expiry with exact selectable identities", async t => {
  const seen = mockQuotes(t);
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.opportunities.length, 6);
  assert.deepEqual(body.unavailable, []);
  for (const row of body.opportunities) {
    assert.equal(row.instrument.expiry, "2026-11-23");
    assert.equal(row.instrument.exchange, "NSE");
    assert.ok(["CE", "PE"].includes(row.instrument.instrumentType));
    assert.ok([90, 100, 110].includes(row.instrument.strikePrice));
    assert.equal(row.instrument.brokerSymbol, `NSE-${row.instrument.tradingSymbol}`);
    assert.ok(row.profitProbability >= row.targetProbability && row.profitProbability <= 1);
    assert.ok(Math.abs(row.ivPercent - 35) < 0.001);
    assert.equal(row.premiumTime, now);
  }
  assert.equal(seen.length, 7);
  assert.equal(seen[0].searchParams.get("segment"), "CASH");
  assert.ok(seen.slice(1).every(url => url.searchParams.get("segment") === "FNO"));
});

test("stale underlying and unknown mappings fail explicitly without querying option premiums", async t => {
  const seen = mockQuotes(t, () => ({ last_trade_time: now - 60_001 }));
  assert.equal((await GET(request())).status, 422);
  assert.equal(seen.length, 1);
  assert.equal((await GET(request(query.replace("NIFTY", "UNKNOWN")))).status, 404);
  assert.equal(seen.length, 1);
});

test("stock option underlyings are excluded before any spot or premium quote is requested", async t => {
  const seen = mockQuotes(t);
  const stockRows = catalog().map(row => ({
    ...row,
    trading_symbol: row.trading_symbol.replaceAll("NIFTY", "RELIANCE"),
    broker_symbol: row.broker_symbol.replaceAll("NIFTY", "RELIANCE"),
    underlying_symbol: "RELIANCE",
    instrument_type: row.instrument_type === "IDX" ? "EQ" : row.instrument_type,
  }));
  t.mock.method(kiteAdapter, "catalog", async () => [...catalog(), ...stockRows]);
  const response = await GET(request(query.replace("NIFTY", "RELIANCE")));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /index options only/);
  assert.equal(seen.length, 0);
});

test("bad option quotes are reported as unavailable instead of receiving invented probabilities", async t => {
  mockQuotes(t, url => url.searchParams.get("trading_symbol").endsWith("-CE") ? { last_trade_time: now - 60_001 } : {});
  const response = await GET(request());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.opportunities.length, 3);
  assert.ok(body.opportunities.every(row => row.instrument.instrumentType === "PE"));
  assert.equal(body.unavailable.length, 3);
  assert.ok(body.unavailable.every(item => /60 seconds/.test(item.reason)));
});

test("expired broker sessions and rate limits terminate the scan with their actual status", async t => {
  mockQuotes(t);
  for (const status of [401, 403, 429]) {
    t.mock.method(kiteAdapter, "read", async () => { throw new BrokerHttpError(status, "Broker denied the quote."); });
    const response = await GET(request());
    assert.equal(response.status, status);
    assert.equal("opportunities" in await response.json(), false);
  }
});
