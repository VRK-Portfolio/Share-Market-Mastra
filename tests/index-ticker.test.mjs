import assert from "node:assert/strict";
import { test } from "node:test";
import { indexTickerQuote } from "../src/lib/market/index-ticker.ts";

const now = Date.parse("2026-12-01T10:00:00+05:30");
const snapshot = {
  symbol: "NIFTY", exchange: "NSE", name: "Nifty 50", price: 25025, previousClose: 25000,
  lastTradeTime: now - 1000, fetchedAt: new Date(now).toISOString(),
};
const tick = (overrides = {}) => ({
  type: "tick", segment: "CASH", exchange: "NSE", symbol: "NIFTY", price: 24950,
  tradeTime: now, receivedAt: new Date(now).toISOString(), observedAt: now, ...overrides,
});

test("index levels and point changes use previous close, including bearish live updates and flat prices", () => {
  const up = indexTickerQuote(snapshot, undefined, now);
  assert.equal(up.price, 25025);
  assert.equal(up.change, 25);
  assert.equal(up.changePercent, 0.1);
  assert.equal(up.direction, "Bullish");
  assert.equal(up.source, "Snapshot");
  const down = indexTickerQuote(snapshot, tick(), now);
  assert.equal(down.price, 24950);
  assert.equal(down.change, -50);
  assert.equal(down.changePercent, -0.2);
  assert.equal(down.direction, "Bearish");
  assert.equal(down.source, "Live");
  const flat = indexTickerQuote(snapshot, tick({ price: 25000 }), now);
  assert.equal(flat.direction, "Flat");
  assert.equal(flat.change, 0);
});

test("index freshness expires at the exact threshold and missing, future or prior-session quotes stay neutral", () => {
  assert.equal(indexTickerQuote({ ...snapshot, lastTradeTime: now - 60000 }, undefined, now).fresh, true);
  for (const time of [null, now - 60001, now + 5001, now - 86400000]) {
    const result = indexTickerQuote({ ...snapshot, lastTradeTime: time }, undefined, now);
    assert.equal(result.fresh, false);
    assert.equal(result.direction, "Stale");
    assert.equal(result.price, snapshot.price);
  }
  assert.equal(indexTickerQuote(snapshot, tick(), now + 60001).direction, "Stale");
});

test("unrelated, stale and older live ticks cannot overwrite an index snapshot", () => {
  for (const override of [
    { symbol: "BANKNIFTY" }, { exchange: "BSE" }, { segment: "FNO" },
    { tradeTime: now - 2000 }, { observedAt: now - 60001 },
    { tradeTime: now - 60001, receivedAt: new Date(now).toISOString() },
  ]) {
    const result = indexTickerQuote(snapshot, tick(override), now);
    assert.equal(result.price, snapshot.price);
    assert.equal(result.source, "Snapshot");
  }
});

test("a new-session tick cannot use the previous session's previous-close baseline", () => {
  const result = indexTickerQuote({ ...snapshot, lastTradeTime: now - 86400000 }, tick(), now);
  assert.equal(result.price, snapshot.price);
  assert.equal(result.direction, "Stale");
  assert.equal(result.source, "Snapshot");
});

test("indices use exchange quote time without fabricating a last trade or refreshing old quotes at receipt", () => {
  const index = { ...snapshot, lastTradeTime: null, quoteTime: now - 1000 };
  const result = indexTickerQuote(index, undefined, now);
  assert.equal(result.fresh, true);
  assert.equal(result.direction, "Bullish");
  assert.equal(result.quoteTime, index.quoteTime);
  assert.equal(index.lastTradeTime, null);
  const live = indexTickerQuote(index, tick(), now);
  assert.equal(live.source, "Live");
  assert.equal(live.direction, "Bearish");
  assert.equal(indexTickerQuote({ ...index, quoteTime: now - 60001 }, undefined, now).direction, "Stale");
  assert.equal(indexTickerQuote({ ...index, quoteTime: now - 86400000 }, tick(), now).source, "Snapshot");
});
