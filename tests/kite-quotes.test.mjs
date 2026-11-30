import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { kiteQuote } from "../src/lib/kite/quotes.ts";

const original = { KITE_API_KEY: process.env.KITE_API_KEY, KITE_API_SECRET: process.env.KITE_API_SECRET };
beforeEach(() => { process.env.KITE_API_KEY = "quote-key"; process.env.KITE_API_SECRET = "quote-secret"; });
afterEach(() => { for (const [key, value] of Object.entries(original)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
test("concurrent consumers batch distinct Kite identities, deduplicate quotes and retain their exact prices", async t => {
  const fetcher = t.mock.method(globalThis, "fetch", async url => {
    assert.deepEqual(new URL(url).searchParams.getAll("i"), ["NSE:RELIANCE", "NFO:NIFTY99NOVFUT"]);
    return Response.json({ status: "success", data: { "NSE:RELIANCE": { last_price: 100 }, "NFO:NIFTY99NOVFUT": { last_price: 200 } } });
  });
  const token = randomUUID(), signal = AbortSignal.timeout(10_000);
  const rows = await Promise.all(["NSE:RELIANCE", "NFO:NIFTY99NOVFUT", "NSE:RELIANCE"].map(key => kiteQuote(key, token, signal)));
  assert.deepEqual(rows.map(row => row.last_price), [100, 200, 100]);
  assert.equal(fetcher.mock.callCount(), 1);
});
test("successive quote HTTP requests for one token start at least one second apart without reusing stale data", async t => {
  const starts = [];
  t.mock.method(globalThis, "fetch", async () => {
    starts.push(performance.now());
    return Response.json({ status: "success", data: { "NSE:RELIANCE": { last_price: starts.length * 100 } } });
  });
  const token = randomUUID(), signal = AbortSignal.timeout(10_000);
  assert.equal((await kiteQuote("NSE:RELIANCE", token, signal)).last_price, 100);
  assert.equal((await kiteQuote("NSE:RELIANCE", token, signal)).last_price, 200);
  assert.ok(starts[1] - starts[0] >= 1000);
});
test("cancelled consumers do not cancel another consumer's batch or receive its quote", async t => {
  const controller = new AbortController();
  const fetcher = t.mock.method(globalThis, "fetch", async url => {
    assert.deepEqual(new URL(url).searchParams.getAll("i"), ["NSE:RELIANCE"]);
    return Response.json({ status: "success", data: { "NSE:RELIANCE": { last_price: 100 } } });
  });
  const token = randomUUID();
  const cancelled = kiteQuote("NFO:NIFTY99NOVFUT", token, controller.signal);
  const live = kiteQuote("NSE:RELIANCE", token, AbortSignal.timeout(10_000));
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal((await live).last_price, 100);
  assert.equal(fetcher.mock.callCount(), 1);
});
test("missing quote identities fail explicitly and broker rate limits impose cooldown without retries", async t => {
  const fetcher = t.mock.method(globalThis, "fetch", async () => Response.json({ status: "success", data: {} }));
  await assert.rejects(kiteQuote("NSE:RELIANCE", randomUUID(), AbortSignal.timeout(10_000)), /did not return/);
  fetcher.mock.mockImplementation(async () => Response.json({ status: "error", message: "Too many requests" }, { status: 429, headers: { "Retry-After": "7" } }));
  const token = randomUUID(), signal = AbortSignal.timeout(10_000);
  await assert.rejects(kiteQuote("NSE:RELIANCE", token, signal), error => error.status === 429);
  await assert.rejects(kiteQuote("NSE:RELIANCE", token, signal), error => error.status === 429 && error.retryAfterSeconds > 0);
  assert.equal(fetcher.mock.callCount(), 2);
});
