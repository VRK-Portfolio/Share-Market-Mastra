import assert from "node:assert/strict";
import { test } from "node:test";
import { GET } from "../src/app/api/upstox/session/route.ts";

const request = (query = "order_id=ORDER123", authorization = "Bearer synthetic-token") =>
  new Request(`http://localhost/api/upstox/session?${query}`, { headers: authorization ? { authorization } : {} });
test("order details use exact broker order IDs and authenticated Upstox V2 requests", async t => {
  const payload = { status: "success", data: { order_id: "ORDER123", status: "complete" } };
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), payload);
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(String(url), "https://api.upstox.com/v2/order/details?order_id=ORDER123");
  assert.equal(options.headers.Authorization, "Bearer synthetic-token");
  assert.equal(options.cache, "no-store");
  assert.equal(response.headers.get("cache-control"), "no-store");
});
test("missing credentials and unsafe IDs are rejected before a broker request", async t => {
  const upstream = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected request"); });
  for (const authorization of ["", "Basic token", "Bearer", "Bearer token extra"]) {
    assert.equal((await GET(request(undefined, authorization))).status, 401);
  }
  for (const query of ["", "order_id=..", "order_id=order%2F123", "order_id=%20", `order_id=${"a".repeat(101)}`]) {
    assert.equal((await GET(request(query))).status, 400);
  }
  assert.equal(upstream.mock.callCount(), 0);
});
test("broker errors retain safe status diagnostics, not raw messages or credentials", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    status: "error", errors: [{ errorCode: "UDAPI100050", message: "synthetic-token" }],
  }, { status: 403 }));
  const response = await GET(request());
  assert.equal(response.status, 403);
  assert.ok(!(await response.text()).includes("synthetic-token"));
});
test("network and malformed-response errors remain explicit gateway failures", async t => {
  t.mock.method(console, "error", () => {});
  const upstream = t.mock.method(globalThis, "fetch", async () => {});
  for (const implementation of [
    async () => { throw new TypeError("Network failed"); },
    async () => new Response("invalid JSON"),
    async () => Response.json({ status: "error" }),
  ]) {
    upstream.mock.mockImplementation(implementation);
    const response = await GET(request());
    assert.equal(response.status, 502);
    assert.ok((await response.json()).error);
  }
});
