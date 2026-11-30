import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { POST, GET } from "../src/app/api/kite/orders/route.ts";
import { sessionCookie } from "../src/lib/broker/session.ts";
import { loadPreview, loadResult, claimOrder } from "../src/lib/broker/order-store.ts";
import { closePaperDatabase } from "../src/lib/paper/database.ts";
import { kiteCsv, kiteQuote, mockOrderDatabase } from "./helpers/kite-fixtures.mjs";
import { Collection } from "mongodb";

const names = ["KITE_API_KEY", "KITE_API_SECRET", "KITE_SESSION_SECRET", "KITE_LIVE_ORDERS_ENABLED", "MONGODB_URI", "MONGODB_DB"];
const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
const token = "private-orders-token";
const selection = { symbol: "RELIANCE", exchange: "NSE", segment: "CASH", product: "MIS", side: "BUY", orderType: "LIMIT", quantity: 2, limitPrice: 100.05, execution: "LIVE" };
let now = Date.parse("2026-11-17T11:30:00+05:30");
beforeEach(t => {
  now += 3_600_001;
  process.env.KITE_API_KEY = "test-key"; process.env.KITE_API_SECRET = "test-secret";
  process.env.KITE_SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.KITE_LIVE_ORDERS_ENABLED = "true";
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017"; process.env.MONGODB_DB = "kite_order_tests";
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  mockOrderDatabase(t);
});
afterEach(async () => {
  await closePaperDatabase();
  for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});
function request(body, secret = token, headers = {}) {
  return new Request("https://terminal.test/api/kite/orders", { method: "POST",
    headers: { "Content-Type": "application/json", ...(secret ? { cookie: sessionCookie(secret).split(";")[0] } : {}), ...headers }, body: JSON.stringify(body) });
}
function market(t, settings = {}) {
  let submitted;
  const fetcher = t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://api.kite.trade");
    if (url.pathname === "/instruments") return new Response(kiteCsv);
    if (url.pathname === "/quote") {
      const key = url.searchParams.get("i");
      return Response.json({ status: "success", data: { [key]: kiteQuote(now, { last_trade_time: settings.time === null ? null : new Date(settings.time ?? now).toISOString() }) } });
    }
    if (url.pathname === "/user/profile") return Response.json({ status: "success", data: { user_id: "AB1234" } });
    if (url.pathname === "/portfolio/holdings") return Response.json({ status: "success", data: [{ tradingsymbol: "RELIANCE", exchange: "NSE", isin: "ISIN", quantity: settings.holdings ?? 10, used_quantity: 0, average_price: 90 }] });
    if (url.pathname === "/portfolio/positions") return Response.json({ status: "success", data: { net: [{ tradingsymbol: "NIFTY99NOV25000CE", exchange: "NFO", product: "NRML", quantity: settings.positions ?? 65, average_price: 100, realised: 0 }] } });
    if (url.pathname === "/orders/regular") {
      submitted = new URLSearchParams(init.body);
      if (settings.create) return settings.create(init);
      return Response.json({ status: "success", data: { order_id: "KITEORDER1" } });
    }
    if (url.pathname.startsWith("/orders")) return Response.json({ status: "success", data: settings.missing ? [] : [{
      order_id: "KITEORDER1", status: settings.status ?? "COMPLETE", tag: submitted?.get("tag") ?? settings.tag,
      tradingsymbol: submitted?.get("tradingsymbol") ?? "RELIANCE", exchange: submitted?.get("exchange") ?? "NSE",
      transaction_type: submitted?.get("transaction_type") ?? "BUY", product: submitted?.get("product") ?? "MIS", quantity: Number(submitted?.get("quantity") ?? 2),
      ...settings.orderRow,
    }] });
    throw new Error("Unexpected endpoint");
  });
  return fetcher;
}
async function preview(order = selection) {
  const response = await POST(request(order));
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
const confirms = review => POST(request({ reference: review.reference, confirmed: true }));
const statusRequest = reference => new Request(`https://terminal.test/api/kite/orders?reference=${reference}`, { headers: { cookie: sessionCookie(token).split(";")[0] } });
const creates = fetcher => fetcher.mock.calls.filter(call => new URL(call.arguments[0]).pathname === "/orders/regular");

test("immutable MongoDB review and explicit confirmation place exactly one Kite regular order, never a Broker order", async t => {
  const upstream = market(t);
  const review = await preview();
  assert.equal(creates(upstream).length, 0);
  assert.equal(await loadPreview("another-token", review.reference), null);
  const result = await (await confirms(review)).json();
  assert.equal(result.brokerStatus, "ACKED");
  assert.equal(result.brokerOrderId, "KITEORDER1");
  assert.equal((await confirms(review)).status, 200);
  assert.equal(creates(upstream).length, 1);
  const init = creates(upstream)[0].arguments[1];
  assert.equal(init.headers.Authorization, `token test-key:${token}`);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)), {
    tradingsymbol: "RELIANCE", exchange: "NSE", transaction_type: "BUY", order_type: "LIMIT", quantity: "2", product: "MIS", validity: "DAY", tag: review.reference, price: "100.05",
  });
  assert.equal((await GET(statusRequest(review.reference))).status, 200);
  assert.equal((await loadResult(review.reference)).brokerStatus, "EXECUTED");
});
test("atomic persistent claim prevents simultaneous confirmations, including independently loaded reviews", async t => {
  const upstream = market(t);
  const review = await preview();
  const [a, b] = await Promise.all([confirms(review), confirms(review)]);
  assert.ok([a.status, b.status].every(value => [200, 409].includes(value)));
  assert.equal(creates(upstream).length, 1);
  assert.equal(await claimOrder(review.reference), false);
});
test("session, origin, confirmation, lots, ticks, expiry and product validation cannot dispatch orders", async t => {
  const upstream = market(t);
  assert.equal((await POST(request(selection, null))).status, 401);
  assert.equal((await POST(request(selection, token, { origin: "https://other.test" }))).status, 403);
  for (const order of [{ ...selection, quantity: 0 }, { ...selection, quantity: 1.5 }, { ...selection, product: "NRML" },
    { ...selection, limitPrice: 100.03 }, { reference: "a".repeat(20), confirmed: false },
    { ...selection, symbol: "NIFTY99NOVFUT", segment: "FNO", product: "NRML", quantity: 1 },
    { ...selection, symbol: "NIFTY00NOVFUT", segment: "FNO", product: "NRML", quantity: 65 }]) {
    assert.equal((await POST(request(order))).status, 400);
  }
  assert.equal(creates(upstream).length, 0);
});
test("live trading is disabled until static-egress setup is explicitly acknowledged, and revoking the flag blocks confirmation", async t => {
  const upstream = market(t);
  delete process.env.KITE_LIVE_ORDERS_ENABLED;
  assert.equal((await POST(request(selection))).status, 400);
  process.env.KITE_LIVE_ORDERS_ENABLED = "true";
  const review = await preview();
  process.env.KITE_LIVE_ORDERS_ENABLED = "false";
  const response = await confirms(review);
  assert.equal((await response.json()).state, "NOT_SUBMITTED");
  assert.equal(creates(upstream).length, 0);
});
test("MARKET freshness accepts exactly 60 seconds and rejects stale, missing and future timestamps", async t => {
  const settings = { time: now - 60_000 };
  market(t, settings);
  const order = { ...selection, orderType: "MARKET", limitPrice: null };
  assert.equal((await POST(request(order))).status, 200);
  for (const time of [now - 60_001, null, now + 5001]) {
    settings.time = time;
    assert.equal((await POST(request(order))).status, 400);
  }
});
test("confirmation rechecks quote freshness and expiry rather than trusting review or browser prices", async t => {
  const settings = {};
  const upstream = market(t, settings);
  const review = await preview({ ...selection, orderType: "MARKET", limitPrice: null });
  settings.time = now - 60_001;
  assert.equal((await confirms(review)).status, 400);
  const next = await preview();
  now += 120_001;
  assert.equal((await confirms(next)).status, 400);
  assert.equal(creates(upstream).length, 0);
});
test("F&O routes to NFO/BFO with contract units and MARKET uses required automatic market protection", async t => {
  const upstream = market(t);
  for (const [symbol, exchange, quantity, expected] of [["NIFTY99NOVFUT", "NSE", 65, "NFO"], ["SENSEX99NOVFUT", "BSE", 20, "BFO"]]) {
    const review = await preview({ ...selection, symbol, exchange, segment: "FNO", product: "NRML", quantity, orderType: "MARKET", limitPrice: null });
    assert.equal((await confirms(review)).status, 200);
    const form = new URLSearchParams(creates(upstream).at(-1).arguments[1].body);
    assert.equal(form.get("exchange"), expected);
    assert.equal(form.get("quantity"), String(quantity));
    assert.equal(form.get("market_protection"), "-1");
    assert.equal(form.has("price"), false);
  }
});
test("delivery and option SELL remain exit-only using actual Kite inventory, not paper positions", async t => {
  const settings = { holdings: 1, positions: 0 };
  const upstream = market(t, settings);
  assert.equal((await POST(request({ ...selection, side: "SELL", product: "CNC" }))).status, 400);
  assert.equal((await POST(request({ ...selection, symbol: "NIFTY99NOV25000CE", segment: "FNO", product: "NRML", side: "SELL", quantity: 65 }))).status, 400);
  settings.positions = 65;
  await preview({ ...selection, symbol: "NIFTY99NOV25000CE", segment: "FNO", product: "NRML", side: "SELL", quantity: 65 });
  assert.equal(creates(upstream).length, 0);
});
test("network/JSON failures after dispatch stay UNKNOWN, cannot retry, and can reconcile by broker tag", async t => {
  const settings = { create: () => { throw new Error("lost-response"); }, missing: true };
  const upstream = market(t, settings);
  const review = await preview();
  assert.equal((await (await confirms(review)).json()).state, "UNKNOWN");
  await confirms(review);
  assert.equal(creates(upstream).length, 1);
  assert.equal((await (await GET(statusRequest(review.reference))).json()).state, "UNKNOWN");
  settings.missing = false;
  assert.equal((await (await GET(statusRequest(review.reference))).json()).brokerStatus, "EXECUTED");
});
test("paper order review mode never reaches Kite's order endpoint", async t => {
  const upstream = market(t);
  for (const orderType of ["LIMIT", "MARKET"]) {
    const review = await preview({ ...selection, execution: "PAPER", orderType, limitPrice: orderType === "MARKET" ? null : 100.05 });
    const result = await (await confirms(review)).json();
    assert.equal(result.state, orderType === "MARKET" ? "PAPER_FILLED" : "PAPER_PENDING");
  }
  assert.equal(creates(upstream).length, 0);
});
test("MongoDB review/claim failures block dispatch and failed outcome persistence cannot erase the permanent attempt", async t => {
  const upstream = market(t);
  const review = await preview();
  const update = Collection.prototype.updateOne;
  const blocked = t.mock.method(Collection.prototype, "updateOne", async () => ({ acknowledged: false, matchedCount: 1 }));
  assert.equal((await confirms(review)).status, 502);
  assert.equal(creates(upstream).length, 0);
  blocked.mock.mockImplementation(async function (filter, change, options) {
    if (change.$set.result) throw new Error("Outcome persistence failed");
    return update.call(this, filter, change, options);
  });
  assert.equal((await confirms(review)).status, 502);
  assert.equal(creates(upstream).length, 1);
  assert.equal((await (await confirms(review)).json()).state, "UNKNOWN");
  assert.equal(creates(upstream).length, 1);
});
test("acknowledged, rejected and partial broker states never imply a fill; mismatched instructions and unknown states fail closed", async t => {
  const settings = { status: "OPEN" };
  market(t, settings);
  const review = await preview();
  await confirms(review);
  for (const [status, expected] of [["OPEN", "ACKED"], ["VALIDATION PENDING", "NEW"], ["REJECTED", "REJECTED"], ["CANCELLED", "CANCELLED"]]) {
    settings.status = status;
    assert.equal((await (await GET(statusRequest(review.reference))).json()).brokerStatus, expected);
  }
  settings.status = "UNRECOGNIZED";
  assert.equal((await GET(statusRequest(review.reference))).status, 502);
  settings.status = "COMPLETE"; settings.orderRow = { quantity: 999 };
  assert.equal((await GET(statusRequest(review.reference))).status, 502);
});
test("Kite token denial is revalidated read-only, preserves a valid login, and never retries placement", async t => {
  const upstream = market(t, { create: () => Response.json({
    status: "error", error_type: "TokenException", message: `Order denied ${token} test-secret`,
  }, { status: 403 }) });
  const review = await preview();
  const response = await confirms(review);
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.state, "NOT_SUBMITTED");
  assert.match(body.message, /token is valid/);
  assert.ok(!JSON.stringify(body).includes(token));
  assert.ok(!JSON.stringify(body).includes("test-secret"));
  assert.equal(response.headers.get("set-cookie"), null);
  await confirms(review);
  assert.equal(creates(upstream).length, 1);
});
