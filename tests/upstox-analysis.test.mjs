import { marketMock as brokerMock, brokerMock as catalogBrokerMock, fixtureSymbol, catalogUrl } from "./upstox-fixtures.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { GET } from "../src/app/api/upstox/analysis/route.ts";
import { upstoxCandlesSchema, upstoxQuoteSchema, marketAnalysisSchema } from "../src/lib/upstox/market-schemas.ts";
import { sessionCookie } from "../src/lib/upstox/session.ts";
import { calculateIndicators } from "../src/lib/market/indicators.ts";
import { historicalRequests } from "../src/lib/upstox/historical-requests.ts";
import { GET as benchmarkGET } from "../src/app/api/upstox/benchmark/route.ts";
import { setImmediate } from "node:timers/promises";

let fixtureClock = Date.now();
const originalSecret = process.env.UPSTOX_SESSION_SECRET;
const token = "test-market-access-token";
beforeEach((t) => {
  fixtureClock += 3_600_001;
  t.mock.method(Date, "now", () => fixtureClock);
  t.mock.method(historicalRequests, "run", async (_token, _signal, request) => request());
  process.env.UPSTOX_SESSION_SECRET = randomBytes(32).toString("hex");
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.UPSTOX_SESSION_SECRET;
  else process.env.UPSTOX_SESSION_SECRET = originalSecret;
});

const quote = {
  status: "SUCCESS",
  payload: {
    last_price: 150.75, day_change: -1.25, day_change_perc: -0.82,
    ohlc: { open: 151, high: 153, low: 150, close: 152 },
    volume: 45678, last_trade_time: Date.parse("2026-11-10T15:29:00+05:30"),
  },
};

function history(count = 80) {
  return { status: "SUCCESS", payload: { candles: Array.from({ length: count }, (_, index) => {
    const time = Math.floor((Date.now() - 3 * 86400_000) / 1000) + index * 900;
    const close = 140 + index * 0.1 + Math.sin(index);
    return [time, close - 0.2, close + 0.5, close - 0.5, close, 100 + index, null];
  }) } };
}

function request(query = "symbol=TESTEQ&exchange=NSE&interval=15minute", cookie = sessionCookie(token)) {
  return new Request(`http://localhost/api/upstox/analysis?${query}`, {
    headers: cookie ? { Cookie: cookie.split(";")[0] } : {},
  });
}

function mockMarket(t, candles = history()) {
  return brokerMock(t, async (url) =>
    Response.json(url.pathname === "/v2/market-quote/quotes" ? quote : candles));
}

test("analysis uses the session and official quote/current historical APIs and calculates real indicators", async (t) => {
  const candles = history();
  const upstream = mockMarket(t, candles);
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.ok(marketAnalysisSchema.safeParse(result).success);
  assert.equal(result.symbol, "TESTEQ");
  assert.equal(result.exchange, "NSE");
  assert.equal(result.interval, "15minute");
  assert.equal(result.quote.price, 150.75);
  assert.equal(result.quote.previousClose, 152);
  assert.equal(result.quote.lastTradeTime, quote.payload.last_trade_time);
  assert.equal(result.candles.length, 80);
  assert.equal(result.omittedCandles, 0);
  const expected = calculateIndicators(upstoxCandlesSchema.parse(candles));
  assert.deepEqual(result.technical, {
    ...expected,
    supertrend: { value: expected.supertrend.value, direction: expected.supertrend.direction },
  });
  assert.ok(result.technical.ema50 !== null);
  const calls = upstream.mock.calls.map(({ arguments: args }) => args).filter(([url]) => String(url) !== catalogUrl);
  assert.equal(calls.length, 3);
  const [quoteUrl] = calls.find(([url]) => url.pathname === "/v2/market-quote/quotes");
  assert.equal(fixtureSymbol(quoteUrl), "TESTEQ");
  const [historyUrl] = calls.find(([url]) => url.pathname?.includes("/historical-candle"));
  assert.ok(historyUrl.pathname.includes("NSE_EQ%7CTESTEQ/minutes/15"));
  assert.equal(historyUrl.search, "");
  for (const [url, options] of calls) {
    assert.equal(url.origin, "https://api.upstox.com");
    assert.equal(url.searchParams.get("segment"), null);
    assert.equal(url.searchParams.get("instrument_key")?.split("|")[0] ?? "NSE_EQ", "NSE_EQ");
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.headers.Accept, "application/json");
    assert.equal(options.headers["X-API-VERSION"], undefined);
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(!url.href.includes(token));
  }
});

test("analysis preserves optional five-level depth and timestamps its receipt before delayed candle history", async (t) => {
  const first = Date.parse("2026-11-17T10:00:00+05:30");
  let clock = first;
  t.mock.method(Date, "now", () => clock);
  const depth = {
    buy: Array.from({ length: 5 }, (_, i) => ({ price: 150 - i * 0.05, quantity: 100 + i })),
    sell: Array.from({ length: 5 }, (_, i) => ({ price: 151 + i * 0.05, quantity: 200 + i })),
  };
  let release;
  const delayed = new Promise((resolve) => { release = resolve; });
  brokerMock(t, async (url) => url.pathname === "/v2/market-quote/quotes"
    ? Response.json({ ...quote, payload: { ...quote.payload, depth } }) : delayed);
  const response = GET(request());
  await setImmediate();
  clock += 10_000;
  release(Response.json(history()));
  const body = await (await response).json();
  assert.deepEqual(body.quote.depth, depth);
  assert.equal(Date.parse(body.quote.depthFetchedAt), first);
  assert.equal(Date.parse(body.fetchedAt), clock);
  assert.ok(marketAnalysisSchema.safeParse(body).success);
  assert.equal(upstoxQuoteSchema.safeParse({ ...quote, payload: {
    ...quote.payload, depth: { ...depth, buy: [{ price: 100, quantity: -1 }] },
  } }).success, false);
  assert.equal(upstoxQuoteSchema.parse(quote).depth, undefined);
});

test("sector benchmarks use authenticated catalogue-verified indices, not arbitrary stock symbols", async (t) => {
  const csv = [
    "exchange,trading_symbol,upstox_symbol,underlying_symbol,instrument_type,expiry_date,strike_price,lot_size,tick_size,segment,name",
    "NSE,TESTINDEX,NSE-TESTINDEX,,IDX,,,1,0.05,CASH,Test Sector Index",
    "NSE,TESTEQ,NSE-TESTEQ,,EQ,,,1,0.05,CASH,Test Stock",
    "BSE,BSEINDEX,BSE-BSEINDEX,,IDX,,,1,0.05,CASH,Test BSE Index",
  ].join("\n");
  const upstream = catalogBrokerMock(t, async (input) =>
    String(input).includes("/market-quote/instruments/exchange/complete.json.gz") ? new Response(csv) : Response.json(quote));
  const benchmarkRequest = (query, authenticated = true) => new Request(`http://localhost/api/upstox/benchmark?${query}`, {
    headers: authenticated ? { cookie: sessionCookie(token).split(";")[0] } : {},
  });
  assert.equal((await benchmarkGET(benchmarkRequest("symbol=TESTINDEX", false))).status, 401);
  assert.equal((await benchmarkGET(benchmarkRequest("exchange=MCX"))).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  const list = await benchmarkGET(benchmarkRequest("exchange=NSE"));
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.deepEqual((await list.json()).indices.map((item) => item.tradingSymbol), ["TESTINDEX"]);
  const calls = upstream.mock.callCount();
  assert.equal((await benchmarkGET(benchmarkRequest("symbol=TESTEQ"))).status, 404);
  assert.equal(upstream.mock.callCount(), calls);
  const snapshot = await benchmarkGET(benchmarkRequest("symbol=TESTINDEX"));
  const body = await snapshot.json();
  assert.equal(snapshot.status, 200);
  assert.equal(body.symbol, "TESTINDEX");
  assert.equal(body.price, quote.payload.last_price);
  const [url, options] = upstream.mock.calls.at(-1).arguments;
  assert.equal(url.searchParams.get("segment"), null);
  assert.equal(fixtureSymbol(url), "TESTINDEX");
  assert.equal(options.headers.Authorization, `Bearer ${token}`);
  assert.equal((await benchmarkGET(benchmarkRequest("symbol=TESTINDEX&exchange=BSE"))).status, 404);
  upstream.mock.mockImplementation(async () => Response.json({
    status: "FAILURE", error: { code: "DENIED", message: "Index quote unavailable." },
  }, { status: 403 }));
  const denied = await benchmarkGET(benchmarkRequest("symbol=TESTINDEX"));
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error, /Index quote unavailable/);
});

test("normalizes exact symbols and encodes ampersands without inventing instrument names", async (t) => {
  const upstream = mockMarket(t);
  const response = await GET(request("symbol=%20m%26m%20&exchange=BSE&interval=1day"));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).symbol, "M&M");
  const urls = upstream.mock.calls.map(({ arguments: [url] }) => url).filter(url => String(url) !== catalogUrl);
  assert.equal(urls.find(url => url.pathname === "/v2/market-quote/quotes").searchParams.get("instrument_key"), "BSE_EQ|M&M");
  assert.ok(urls.find(url => url.pathname.includes("/historical-candle")).pathname.includes("BSE_EQ%7CM%26M/days/1"));
});

test("history lookbacks respect Upstox limits and provide enough history for the selected interval", async (t) => {
  const upstream = mockMarket(t);
  const now = Date.parse("2026-11-11T10:00:00Z");
  t.mock.method(Date, "now", () => now);
  for (const [interval, days, maxDays] of [["15minute", 14, 90], ["1hour", 45, 180], ["1day", 179, 180]]) {
    assert.equal((await GET(request(`symbol=TESTEQ&interval=${interval}`))).status, 200);
    const url = upstream.mock.calls.findLast(({ arguments: [url] }) =>
      url.pathname?.includes("/historical-candle/") && !url.pathname.includes("/intraday/")).arguments[0];
    const parts = url.pathname.split("/");
    const start = Date.parse(parts.at(-1));
    const end = Date.parse(parts.at(-2));
    assert.ok(url.pathname.includes(interval === "15minute" ? "/minutes/15/" : interval === "1hour" ? "/hours/1/" : "/days/1/"));
    assert.ok(end - start >= (days - 1) * 86400_000);
    assert.ok(end - start <= maxDays * 86400_000);
  }
});

test("missing and tampered sessions are rejected before contacting Upstox", async (t) => {
  const upstream = brokerMock(t, () => { throw new Error("Unexpected request"); });
  for (const cookie of ["", "upstox-session=invalid"]) {
    const response = await GET(request(undefined, cookie));
    assert.equal(response.status, 401);
    assert.ok(response.headers.get("set-cookie").includes("Max-Age=0"));
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test("invalid query inputs are rejected rather than returning sample stocks", async (t) => {
  const upstream = brokerMock(t, () => { throw new Error("Unexpected request"); });
  for (const query of [
    "", "symbol=", "symbol=..", "symbol=A/B", "symbol=TEST&exchange=MCX",
    "symbol=TEST&interval=5minute", `symbol=${"A".repeat(101)}`,
  ]) {
    const response = await GET(request(query));
    assert.equal(response.status, 400);
    assert.ok((await response.json()).error);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test("empty or short actual history stays unavailable instead of creating fake candles/indicators", async (t) => {
  const upstream = mockMarket(t, history(0));
  let response = await GET(request());
  let result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.quote.price, 150.75);
  assert.deepEqual(result.candles, []);
  for (const key of ["vwap", "rsi", "atr", "ema20", "ema50", "macd", "supertrend"]) {
    assert.equal(result.technical[key], null, key);
  }
  upstream.mock.mockImplementation(async (url) => Response.json(url.pathname === "/v2/market-quote/quotes" ? quote : history(5)));
  response = await GET(request());
  result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.candles.length, 5);
  assert.equal(result.technical.ema50, null);
  assert.equal(result.technical.macd, null);
});

test("KALYANKJIL analysis omits reported null-open candles and calculates indicators from unchanged complete rows", async (t) => {
  const upstreamHistory = history(230);
  const missing = [21, 48, 75, 102, 129, 156, 183, 190, 217];
  for (const index of missing) upstreamHistory.payload.candles[index][1] = null;
  mockMarket(t, upstreamHistory);
  const response = await GET(request("symbol=KALYANKJIL&exchange=NSE&interval=15minute"));
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.symbol, "KALYANKJIL");
  assert.equal(result.omittedCandles, missing.length);
  assert.equal(result.candles.length, 230 - missing.length);
  const complete = upstreamHistory.payload.candles.filter((_, index) => !missing.includes(index))
    .map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
  assert.deepEqual(result.candles, complete);
  const expected = calculateIndicators(complete);
  assert.deepEqual(result.technical, {
    ...expected,
    supertrend: { value: expected.supertrend.value, direction: expected.supertrend.direction },
  });
  assert.equal(marketAnalysisSchema.parse(result).omittedCandles, missing.length);
  assert.equal(response.headers.has("set-cookie"), false);
});

test("missing OHLC candles, including all-null rows, leave the quote available without fabricated chart data", async (t) => {
  const upstreamHistory = history(5);
  for (let index = 0; index < 4; index++) upstreamHistory.payload.candles[index][index + 1] = null;
  upstreamHistory.payload.candles[4].splice(1, 5, null, null, null, null, null);
  mockMarket(t, upstreamHistory);
  const response = await GET(request());
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.quote.price, quote.payload.last_price);
  assert.equal(result.omittedCandles, 5);
  assert.deepEqual(result.candles, []);
  for (const key of ["vwap", "rsi", "atr", "ema20", "ema50", "macd", "supertrend"]) {
    assert.equal(result.technical[key], null);
  }
});

test("BLSPOLY null candle volumes retain unchanged OHLC and price indicators instead of returning 502", async (t) => {
  const original = history(160);
  const candles = structuredClone(original);
  const missing = [81, 117, 145];
  for (const index of missing) candles.payload.candles[index][5] = null;
  mockMarket(t, candles);
  const response = await GET(request("symbol=BLSPOLY&exchange=NSE&interval=15minute"));
  assert.equal(response.status, 200);
  const result = marketAnalysisSchema.parse(await response.json());
  assert.equal(result.candles.length, original.payload.candles.length);
  assert.equal(result.omittedCandles, 0);
  for (const index of missing) {
    const [time, open, high, low, close] = original.payload.candles[index];
    assert.deepEqual(result.candles[index], { time, open, high, low, close, volume: null });
  }
  const expected = calculateIndicators(upstoxCandlesSchema.parse(original));
  for (const key of ["rsi", "atr", "ema20", "ema50", "macd", "supertrend"]) {
    assert.deepEqual(result.technical[key], expected[key] && typeof expected[key] === "object" && "time" in expected[key]
      ? { value: expected[key].value, direction: expected[key].direction } : expected[key]);
  }
});

test("all missing candle volumes preserve price history and indicators while VWAP remains unavailable", async (t) => {
  const candles = history();
  for (const row of candles.payload.candles) row[5] = null;
  mockMarket(t, candles);
  const response = await GET(request("symbol=BLSPOLY"));
  assert.equal(response.status, 200);
  const result = marketAnalysisSchema.parse(await response.json());
  assert.equal(result.candles.length, 80);
  assert.ok(result.candles.every((candle) => candle.volume === null));
  assert.equal(result.technical.vwap, null);
  assert.deepEqual(result.technical.overlays.vwap, []);
  for (const key of ["rsi", "atr", "ema20", "ema50", "macd", "supertrend"]) assert.notEqual(result.technical[key], null);
});

test("quote parsing handles documented object and unquoted-key string OHLC, with missing metrics explicitly null", () => {
  for (const ohlc of [quote.payload.ohlc, "{open: 151,high: 153,low: 150,close: 152}", JSON.stringify(quote.payload.ohlc)]) {
    const parsed = upstoxQuoteSchema.parse({ ...quote, payload: { ...quote.payload, ohlc, volume: undefined, last_trade_time: null } });
    assert.equal(parsed.open, 151);
    assert.equal(parsed.previousClose, 152);
    assert.equal(parsed.volume, null);
    assert.equal(parsed.lastTradeTime, null);
  }
});

test("historical timestamps are interpreted as IST when zone-less and sorted before indicator calculations", () => {
  const parsed = upstoxCandlesSchema.parse({
    status: "SUCCESS",
    payload: { candles: [
      ["2026-11-10T09:30:00", 100, 102, 99, 101, 200, null],
      ["2026-11-10 09:15:00", 99, 101, 98, 100, 100],
      ["2026-11-10T04:15:00Z", 101, 103, 100, 102, 300],
    ] },
  });
  assert.equal(parsed[0].time, Date.parse("2026-11-10T09:15:00+05:30") / 1000);
  assert.equal(parsed[1].time, Date.parse("2026-11-10T09:30:00+05:30") / 1000);
  assert.equal(parsed[2].time, Date.parse("2026-11-10T09:45:00+05:30") / 1000);
});

test("invalid candle dates, duplicate times, invalid ranges, absent or negative volumes are rejected", () => {
  for (const candles of [
    [["2026-02-30T09:15:00", 100, 102, 99, 101, 100]],
    [["2026-13-01T09:15:00", 100, 102, 99, 101, 100]],
    [["invalid", 100, 102, 99, 101, 100]],
    [[123, 100, 102, 99, 101, 100], [123, 100, 102, 99, 101, 200]],
    [[123, 100, 99, 98, 101, 100]],
    [[123, 100, 102, 99, 101]],
    [[123, 100, 102, 99, 101, -1]],
    [[123, 100, 102, 99, 101, "invalid"]],
    [[123, null, "invalid", 99, 101, 100]],
    [[123, null, 102, 99, 101, -1]],
    [[123, null, 102, 99, 101]],
    [[123, null, 102, 99, 101, 100], [123, 100, 102, 99, 101, 200]],
  ]) {
    assert.equal(upstoxCandlesSchema.safeParse({ status: "SUCCESS", payload: { candles } }).success, false);
  }
});

test("upstream auth, invalid symbols, subscription and rate-limit failures are surfaced without sample fallbacks", async (t) => {
  const upstream = brokerMock(t);
  for (const status of [401, 403, 404, 429, 500]) {
    upstream.mock.mockImplementation(async () => new Response("Upstream error", { status }));
    const response = await GET(request());
    assert.equal(response.status, status);
    assert.ok((await response.json()).error);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.has("set-cookie"), status === 401);
  }
});

test("network, timeout, malformed JSON and unsuccessful payloads fail explicitly without leaking tokens", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const upstream = brokerMock(t);
  for (const implementation of [
    async () => { throw new Error(token); },
    async () => { throw new DOMException("Timed out", "TimeoutError"); },
    async () => new Response("<html>Error</html>"),
    async () => Response.json({ status: "FAILURE" }),
    async () => Response.json({ status: "SUCCESS", payload: {} }),
  ]) {
    upstream.mock.mockImplementation(implementation);
    const response = await GET(request());
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.ok(body.error);
    assert.equal(body.candles, undefined);
  }
  assert.ok(!JSON.stringify(log.mock.calls).includes(token));
});

test("quote 403 exposes Upstox's error code and reason without discarding the account session", async (t) => {
  brokerMock(t, async (url) => url.pathname === "/v2/market-quote/quotes"
    ? Response.json({
      status: "FAILURE",
      error: { code: "GA005", message: "Your Trading API subscription has expired.", metadata: { accessToken: token } },
    }, { status: 403 })
    : Response.json(history()));
  const response = await GET(request());
  const body = await response.json();
  assert.equal(response.status, 403);
  assert.equal(body.upstreamCode, "GA005");
  assert.equal(body.upstreamMessage, "Your Trading API subscription has expired.");
  assert.match(body.error, /GA005/);
  assert.match(body.error, /Trading API subscription has expired/);
  assert.match(body.error, /successful account connection does not confirm market-data access/);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.metadata, undefined);
  assert.ok(!JSON.stringify(body).includes(token));
});

test("502 validation errors identify quote and candle fields without exposing payload values", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const upstream = brokerMock(t);
  for (const [stage, badPayload, field] of [
    ["quote", { ...quote, payload: { ...quote.payload, last_price: token } }, "payload.last_price"],
    ["candles", { status: "SUCCESS", payload: { candles: [[token, 100, 102, 99, 101, 100]] } }, "payload.candles.0.0"],
  ]) {
    upstream.mock.mockImplementation(async (url) => Response.json(
      url.pathname === "/v2/market-quote/quotes" ? stage === "quote" ? badPayload : quote
        : stage === "candles" ? badPayload : history(),
    ));
    const response = await GET(request("symbol=KALYANKJIL&exchange=NSE&interval=15minute"));
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.failureType, "validation");
    assert.equal(body.stage, stage);
    assert.ok(body.validationErrors.some((issue) => issue.field === field || issue.field.endsWith(field.replace("payload", ""))));
    assert.ok(!JSON.stringify(body).includes(token));
  }
  assert.ok(!JSON.stringify(log.mock.calls).includes(token));
});

test("invalid JSON and HTTP-200 failure envelopes retain the failing upstream resource and safe reason", async (t) => {
  t.mock.method(console, "error", () => {});
  const upstream = brokerMock(t);
  for (const [type, implementation] of [
    ["invalid-json", async () => new Response(`<html>${token}</html>`)],
    ["upstream-failure", async () => Response.json({
      status: "FAILURE", error: { code: "GA006", message: `Cannot serve historical data ${token}` },
    })],
  ]) {
    upstream.mock.mockImplementation(async (url) => url.pathname === "/v2/market-quote/quotes"
      ? Response.json(quote) : implementation());
    const response = await GET(request());
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.failureType, type);
    assert.equal(body.stage, "historical candles");
    if (type === "upstream-failure") assert.equal(body.upstreamCode, "GA006");
    assert.ok(!JSON.stringify(body).includes(token));
  }
});

test("502 timeout failures are distinguishable from response validation", async (t) => {
  t.mock.method(console, "error", () => {});
  brokerMock(t, async () => { throw new DOMException("Timed out", "TimeoutError"); });
  const response = await GET(request());
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.equal(body.failureType, "timeout");
  assert.match(body.error, /timed out/);
});

test("upstream diagnostics redact credentials and ignore metadata, headers and unrelated fields", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  brokerMock(t, async () => Response.json({
    status: "FAILURE",
    error: {
      code: "GA005",
      message: `Denied for ${token}; Authorization: Bearer another-credential\nTry again with ${token}`,
      metadata: { accessToken: token },
    },
    accessToken: token,
    headers: { Authorization: `Bearer ${token}` },
  }, { status: 403 }));
  const response = await GET(request());
  const body = await response.json();
  assert.equal(response.status, 403);
  assert.equal(body.upstreamCode, "GA005");
  assert.match(body.upstreamMessage, /\[redacted\]/);
  assert.ok(!JSON.stringify(body).includes(token));
  assert.ok(!JSON.stringify(body).includes("another-credential"));
  assert.equal(body.accessToken, undefined);
  assert.equal(body.headers, undefined);
  assert.equal(log.mock.callCount(), 0);
});

test("non-JSON and malformed error responses retain the original 403 without exposing response bodies", async (t) => {
  const upstream = brokerMock(t);
  for (const implementation of [
    async () => new Response(`<html>Access denied ${token}</html>`, { status: 403, headers: { "Content-Type": "text/html" } }),
    async () => new Response("{invalid", { status: 403, headers: { "Content-Type": "application/json" } }),
    async () => Response.json({ error: "Access denied" }, { status: 403 }),
  ]) {
    upstream.mock.mockImplementation(implementation);
    const response = await GET(request());
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.match(body.error, /Upstox denied access/);
    assert.ok(!JSON.stringify(body).includes(token));
    assert.ok(!JSON.stringify(body).includes("<html>"));
  }
});

test("when one upstream request fails the remaining market request is aborted", async (t) => {
  const signals = [];
  brokerMock(t, async (url, options) => {
    signals.push(options.signal);
    if (url.pathname === "/v2/market-quote/quotes") return new Response("Not found", { status: 404 });
    return new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  });
  const response = await GET(request());
  assert.equal(response.status, 404);
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
});

test("unconfigured sessions fail explicitly", async (t) => {
  const cookie = sessionCookie(token);
  delete process.env.UPSTOX_SESSION_SECRET;
  t.mock.method(console, "error", () => {});
  const response = await GET(request(undefined, cookie));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /UPSTOX_SESSION_SECRET/);
});
