import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeKiteTicks } from "../src/lib/kite/ticks.ts";
import { subscribeKiteFeed } from "../src/lib/kite/browser-feed.ts";
import { applyLiveTick, feedSelectionsSchema } from "../src/lib/broker/live-schemas.ts";

function frame(packets) {
  const buffer = new ArrayBuffer(2 + packets.reduce((total, packet) => total + packet.byteLength + 2, 0));
  const view = new DataView(buffer);
  view.setUint16(0, packets.length);
  let offset = 2;
  for (const packet of packets) {
    view.setUint16(offset, packet.byteLength); offset += 2;
    new Uint8Array(buffer, offset, packet.byteLength).set(new Uint8Array(packet)); offset += packet.byteLength;
  }
  return buffer;
}
function packet(token, price = 100.25, timestamp = 1_795_000_000, length = 184) {
  const data = new ArrayBuffer(length);
  const view = new DataView(data);
  view.setUint32(0, token);
  view.setUint32(4, Math.round(price * 100));
  if ([184, 32].includes(length)) view.setUint32(length === 184 ? 44 : 28, timestamp);
  return data;
}
test("binary full equity/F&O/index ticks use broker timestamps and paise exactly once, not receipt time", () => {
  const ticks = decodeKiteTicks(frame([packet(257), packet(514, 150.55), packet(265, 25000.25, 1_795_000_001, 32)]));
  assert.deepEqual(ticks.map(tick => tick.price), [100.25, 150.55, 25000.25]);
  assert.equal(ticks[0].tradeTime, 1_795_000_000_000);
  assert.equal(ticks[2].tradeTime, 1_795_000_001_000);
  assert.deepEqual(decodeKiteTicks(new ArrayBuffer(1)), []);
  assert.deepEqual(decodeKiteTicks(frame([packet(257, 100, 0), packet(257, 100, 0, 8), packet(257, 100, 0, 44)])), []);
});
test("truncated packets, invalid lengths and trailing bytes are rejected instead of misattributed", () => {
  const valid = frame([packet(257)]);
  assert.throws(() => decodeKiteTicks(valid.slice(0, -1)));
  assert.throws(() => decodeKiteTicks(frame([packet(257, 100, 100, 40)])));
  const trailing = new Uint8Array(valid.byteLength + 1);
  trailing.set(new Uint8Array(valid));
  assert.throws(() => decodeKiteTicks(trailing.buffer));
});
test("consumers share one browser socket, reference-count subscriptions and route only matching stock/F&O ticks", async t => {
  const sockets = [];
  class Socket {
    static OPEN = 1;
    readyState = 0;
    sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    send(message) { this.sent.push(JSON.parse(message)); }
    close() { this.readyState = 3; this.onclose?.(); }
    connect() { this.readyState = 1; this.onopen?.(); }
  }
  t.mock.property(globalThis, "WebSocket", Socket);
  t.mock.method(globalThis, "fetch", async input => {
    const selections = JSON.parse(new URL(input, "https://terminal.test").searchParams.get("instruments"));
    return Response.json({ apiKey: "test-key", accessToken: "private-token", instruments: selections.map(item => ({
      ...item, exchangeToken: item.symbol === "RELIANCE" ? "257" : "514", instrumentType: item.segment === "FNO" ? "FUT" : "EQ",
    })) });
  });
  const first = new AbortController(), second = new AbortController();
  const a = [], b = [], errors = [];
  try {
    await subscribeKiteFeed([{ symbol: "RELIANCE", exchange: "NSE", segment: "CASH" }], first.signal,
      { connected() {}, tick: value => a.push(value), error: (_, message) => errors.push(message) });
    sockets[0].connect();
    await subscribeKiteFeed([{ symbol: "NIFTY99NOVFUT", exchange: "NSE", segment: "FNO" }], second.signal,
      { connected() {}, tick: value => b.push(value), error: (_, message) => errors.push(message) });
    assert.equal(sockets.length, 1);
    sockets[0].onmessage({ data: frame([packet(257), packet(514)]) });
    assert.equal(a.length, 1); assert.equal(b.length, 1);
    assert.equal(a[0].symbol, "RELIANCE"); assert.equal(b[0].segment, "FNO");
    assert.equal(a[0].paperQuoteProof, "kite:verify-rest");
    first.abort();
    assert.equal(sockets[0].readyState, 1);
    assert.ok(sockets[0].sent.some(value => value.a === "unsubscribe" && value.v.includes(257)));
    sockets[0].onmessage({ data: frame([packet(257), packet(514)]) });
    assert.equal(a.length, 1); assert.equal(b.length, 2);
    assert.equal(errors.length, 0);
    second.abort();
    assert.equal(sockets[0].readyState, 3);
  } finally { first.abort(); second.abort(); }
});
test("unauthorized bootstrap never opens a WebSocket and cross-instrument authorization is rejected", async t => {
  const errors = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Expired" }, { status: 401 }));
  const controller = new AbortController();
  try {
    await subscribeKiteFeed([{ symbol: "RELIANCE", exchange: "NSE", segment: "CASH" }], controller.signal,
      { connected() { throw new Error("Must not connect"); }, tick() { throw new Error("Must not tick"); }, error: (code, message) => errors.push([code, message]) });
    assert.equal(errors[0][0], 401);
  } finally { controller.abort(); }
});
test("index display metadata never enters strict feed requests, and timestamped index packets reach the listener", async t => {
  const sockets = [], ticks = [];
  class Socket {
    static OPEN = 1;
    readyState = 0;
    constructor() { sockets.push(this); }
    send() {}
    close() { this.readyState = 3; this.onclose?.(); }
  }
  t.mock.property(globalThis, "WebSocket", Socket);
  t.mock.method(globalThis, "fetch", async input => {
    const selections = feedSelectionsSchema.parse(JSON.parse(new URL(input, "https://terminal.test").searchParams.get("instruments")));
    assert.deepEqual(selections, [{ symbol: "NIFTY", exchange: "NSE", segment: "CASH" }]);
    return Response.json({ apiKey: "test-key", accessToken: "private-token", instruments: [
      { ...selections[0], exchangeToken: "265", instrumentType: "IDX" },
    ] });
  });
  const controller = new AbortController();
  try {
    await subscribeKiteFeed([{ symbol: "NIFTY", exchange: "NSE", segment: "CASH", label: "NIFTY 50" }], controller.signal,
      { connected() {}, tick: value => ticks.push(value), error: (_, message) => assert.fail(message) });
    sockets[0].readyState = Socket.OPEN;
    sockets[0].onopen();
    sockets[0].onmessage({ data: frame([packet(265, 25929.6, 1_795_000_001, 32)]) });
    assert.equal(ticks.length, 1);
    assert.equal(ticks[0].price, 25929.6);
    assert.equal(ticks[0].tradeTime, 1_795_000_001_000);
    assert.equal(ticks[0].paperQuoteProof, undefined);
  } finally { controller.abort(); }
});
test("live tick application preserves candle indicators, skips old trades and rejects another instrument", () => {
  const data = { symbol: "RELIANCE", exchange: "NSE", segment: "CASH", candles: [{ close: 99 }], technical: { rsi: 50 }, quote: { price: 100, previousClose: 95, lastTradeTime: 1000 } };
  const tick = { symbol: "RELIANCE", exchange: "NSE", segment: "CASH", price: 105, tradeTime: 2000 };
  const next = applyLiveTick(data, tick);
  assert.equal(next.quote.change, 10);
  assert.equal(next.technical, data.technical);
  assert.equal(next.candles, data.candles);
  assert.equal(applyLiveTick(data, { ...tick, tradeTime: 500 }), data);
  assert.equal(applyLiveTick(data, { ...tick, symbol: "OTHER" }), data);
});
