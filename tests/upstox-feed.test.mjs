import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import protobuf from "protobufjs";
import { decodeTicks, runFeed } from "../scripts/upstox/feed.mjs";

const instruments = [{ instrumentKey: "NSE_EQ|INE002A01018" }, { instrumentKey: "NSE_FO|12345" }];
const tick = { ltp: 123.45, ltt: "1794891600000" };
const authorizedUrl = "wss://feed.upstox.com/market-data-feeder/v3/feeds?code=synthetic-private-code";
const authorization = () => Response.json({ status: "success", data: { authorized_redirect_uri: authorizedUrl } });
const root = await protobuf.load(createRequire(import.meta.url).resolve("upstox-js-sdk/dist/feeder/proto/MarketDataFeedV3.proto"));
const FeedResponse = root.lookupType("com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse");
test("SDK protobuf JSON routes exact contract ticks and validates timestamps and prices", () => {
  const data = Buffer.from(JSON.stringify({ feeds: { [instruments[1].instrumentKey]: { ltpc: tick } } }));
  assert.deepEqual(decodeTicks(data, instruments), [{ type: "tick", subscription: 1, price: 123.45, tradeTime: Number(tick.ltt) }]);
  assert.deepEqual(decodeTicks({ type: "market_info" }, instruments), []);
  for (const feeds of [
    { "NSE_EQ|other": { ltpc: tick } },
    { [instruments[0].instrumentKey]: { ltpc: { ...tick, ltp: -1 } } },
    { [instruments[0].instrumentKey]: { ltpc: { ...tick, ltt: "invalid" } } },
  ]) assert.throws(() => decodeTicks({ feeds }, instruments));
});
test("worker authorizes once, sends a binary LTPC subscription and decodes real protobuf frames", { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => { for (const client of server.clients) client.terminate(); server.close(); });
  await new Promise(resolve => server.once("listening", resolve));
  const subscription = new Promise(resolve => server.on("connection", (socket, request) => socket.once("message", (data, isBinary) => {
    resolve({ data: JSON.parse(data.toString()), isBinary, headers: request.headers });
    socket.send(FeedResponse.encode(FeedResponse.fromObject({
      feeds: { [instruments[1].instrumentKey]: { ltpc: tick } },
    })).finish());
  })));
  const output = [];
  let gotTick;
  const received = new Promise(resolve => { gotTick = resolve; });
  let socket;
  const fetchImpl = t.mock.fn(async (url, options) => {
    assert.equal(url, "https://api.upstox.com/v3/feed/market-data-feed/authorize");
    assert.equal(options.headers.Authorization, "Bearer synthetic-token");
    assert.equal(options.headers.Accept, "application/json");
    assert.equal(options.redirect, "error");
    return authorization();
  });
  const stop = await runFeed({ accessToken: "synthetic-token", instruments }, item => {
    output.push(item);
    if (item.type === "tick") gotTick();
  }, { fetchImpl, createSocket: (url, options) => {
    assert.equal(url, authorizedUrl);
    socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`, options);
    return socket;
  } });
  t.after(stop);
  const request = await subscription;
  assert.equal(request.headers.authorization, "Bearer synthetic-token");
  assert.equal(request.headers.accept, "*/*");
  assert.equal(request.isBinary, true);
  assert.equal(request.data.method, "sub");
  assert.deepEqual(request.data.data, { instrumentKeys: instruments.map(item => item.instrumentKey), mode: "ltpc" });
  await received;
  assert.deepEqual(output.map(item => item.type), ["connected", "tick"]);
  assert.deepEqual(output[1], { type: "tick", subscription: 1, price: tick.ltp, tradeTime: Number(tick.ltt) });
  assert.equal(fetchImpl.mock.callCount(), 1);
  stop();
  assert.equal(socket.readyState, WebSocket.CLOSING);
  assert.ok(!JSON.stringify(output).includes("synthetic-private-code"));
});
test("authorization failures preserve safe broker codes and never attempt a WebSocket connection", async () => {
  for (const code of [401, 403, 429]) {
    const output = [];
    await runFeed({ accessToken: "synthetic-private-token", instruments }, item => output.push(item), {
      fetchImpl: async () => Response.json({ status: "error", errors: [{
        errorCode: "UDAPI100050", message: "synthetic-private-token synthetic-private-code",
      }] }, { status: code }),
      createSocket: () => { throw new Error("must not connect"); },
    });
    assert.equal(output[0].code, code);
    assert.equal(output[0].stage, "socket-token");
    assert.equal(output[0].upstreamCode, "UDAPI100050");
    assert.ok(!JSON.stringify(output).includes("synthetic-private-token"));
    assert.ok(!JSON.stringify(output).includes("synthetic-private-code"));
  }
});
test("authorization rejects malformed responses and unsafe socket URLs", async () => {
  for (const url of [undefined, "https://feed.upstox.com/", "wss://upstox.com.example.org/",
    "wss://user:private@feed.upstox.com/", "wss://feed.upstox.com:8080/"]) {
    const output = [];
    await runFeed({ accessToken: "synthetic-token", instruments }, item => output.push(item), {
      fetchImpl: async () => Response.json({ status: "success", data: { authorized_redirect_uri: url } }),
      createSocket: () => { throw new Error("must not connect"); },
    });
    assert.deepEqual(output, [{ type: "error", code: 502, stage: "socket-token", failureType: "invalid-response" }]);
  }
});
test("rejected handshakes retain their broker code and terminate sockets before open", async t => {
  const socket = new EventEmitter();
  socket.readyState = WebSocket.CONNECTING;
  socket.terminate = t.mock.fn();
  const output = [];
  let failed;
  const received = new Promise(resolve => { failed = resolve; });
  await runFeed({ accessToken: "synthetic-private-token", instruments }, item => {
    output.push(item); failed();
  }, { fetchImpl: authorization, createSocket: () => socket });
  const response = Readable.from([Buffer.from(JSON.stringify({ errors: [{
    error_code: "UDAPI100073", message: "synthetic-private-token",
  }] }))]);
  response.statusCode = 403;
  socket.emit("unexpected-response", {}, response);
  await received;
  assert.deepEqual(output, [{ type: "error", code: 403, stage: "connection",
    failureType: "connection-failed", upstreamCode: "UDAPI100073" }]);
  assert.equal(socket.terminate.mock.callCount(), 1);
  assert.ok(!JSON.stringify(output).includes("synthetic-private-token"));
});
test("cancellation terminates a pending handshake and prevents late subscriptions", async t => {
  const socket = new EventEmitter();
  socket.readyState = WebSocket.CONNECTING;
  socket.terminate = t.mock.fn(() => { socket.readyState = WebSocket.CLOSED; });
  socket.send = t.mock.fn();
  const output = [];
  const stop = await runFeed({ accessToken: "synthetic-token", instruments }, item => output.push(item),
    { fetchImpl: authorization, createSocket: () => socket });
  stop();
  socket.emit("open");
  assert.equal(socket.terminate.mock.callCount(), 1);
  assert.equal(socket.send.mock.callCount(), 0);
  assert.deepEqual(output, []);
});
test("authorization body timeouts and failed subscription writes do not report connected", async t => {
  const output = [];
  await runFeed({ accessToken: "synthetic-token", instruments }, item => output.push(item), {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new DOMException("Timed out", "TimeoutError"); } }),
    createSocket: () => { throw new Error("must not connect"); },
  });
  assert.deepEqual(output, [{ type: "error", code: 504, stage: "socket-token", failureType: "timeout" }]);
  output.length = 0;
  const socket = new EventEmitter();
  socket.readyState = WebSocket.OPEN;
  socket.terminate = t.mock.fn();
  socket.send = (_data, callback) => callback(new Error("synthetic-private-code"));
  await runFeed({ accessToken: "synthetic-token", instruments }, item => output.push(item),
    { fetchImpl: authorization, createSocket: () => socket });
  socket.emit("open");
  assert.deepEqual(output, [{ type: "error", code: 502, stage: "subscription", failureType: "subscription-failed" }]);
  assert.equal(socket.terminate.mock.callCount(), 1);
});
test("worker rejects duplicate subscriptions before opening a connection", async () => {
  await assert.rejects(runFeed({ accessToken: "synthetic-token", instruments: [instruments[0], instruments[0]] },
    () => {}, { fetchImpl: () => { throw new Error("must not authorize"); } }), /must be unique/);
});
