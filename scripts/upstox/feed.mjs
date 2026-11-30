import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import WebSocket from "ws";
import protobuf from "protobufjs";

const require = createRequire(import.meta.url);
const protoPath = require.resolve("upstox-js-sdk/dist/feeder/proto/MarketDataFeedV3.proto");
const authorizationSchema = z.object({
  status: z.literal("success"),
  data: z.object({ authorized_redirect_uri: z.string().url().refine(value => {
    const url = new URL(value);
    return url.protocol === "wss:" && !url.username && !url.password && !url.hash &&
      (!url.port || url.port === "443") &&
      (url.hostname === "upstox.com" || url.hostname.endsWith(".upstox.com"));
  }) }),
});

function brokerErrorCode(body) {
  const code = body?.errors?.[0]?.errorCode ?? body?.errors?.[0]?.error_code;
  return typeof code === "string" && /^UDAPI\d{1,16}$/.test(code) ? code : undefined;
}

const instrumentSchema = z.object({
  instrumentKey: z.string().regex(/^(?:NSE|BSE)_(?:EQ|FO|INDEX)\|[^|]+$/),
});
const inputSchema = z.object({
  accessToken: z.string().regex(/^[\x21-\x7E]{1,3000}$/),
  instruments: z.array(instrumentSchema).min(1).max(50),
});
const tickSchema = z.object({
  ltp: z.number().finite().positive(),
  ltt: z.union([z.string().regex(/^\d+$/).transform(Number), z.number()])
    .pipe(z.number().safe().int().positive()),
});

export function decodeTicks(data, instruments) {
  const body = typeof data === "string" || Buffer.isBuffer(data) ? JSON.parse(data.toString()) : data;
  const message = z.object({ feeds: z.record(z.string(), z.unknown()).optional() }).parse(body);
  if (!message.feeds) return [];
  return Object.entries(message.feeds).map(([key, value]) => {
    const subscription = instruments.findIndex(item => item.instrumentKey === key);
    if (subscription < 0) throw new Error("Feed contains an unrequested instrument.");
    const row = z.object({ ltpc: tickSchema }).parse(value);
    return { type: "tick", price: row.ltpc.ltp, tradeTime: row.ltpc.ltt, subscription };
  });
}

export async function runFeed(input, emit, {
  fetchImpl = globalThis.fetch,
  createSocket = (url, options) => new WebSocket(url, options),
} = {}) {
  const config = inputSchema.parse(input.instruments ? input : { ...input, instruments: [input] });
  if (new Set(config.instruments.map(item => item.instrumentKey)).size !== config.instruments.length) {
    throw new Error("Feed subscriptions must be unique.");
  }
  let socket;
  let finished = false;
  const disconnect = () => {
    if (!socket || socket.readyState >= WebSocket.CLOSING) return;
    try { socket.terminate(); }
    catch { console.error("Upstox feed cleanup failed."); }
  };
  const stop = () => { finished = true; disconnect(); };
  const finish = (code, stage, failureType, upstreamCode) => {
    if (finished) return;
    finished = true;
    emit({ type: "error", code, stage, failureType,
      ...(upstreamCode && !upstreamCode.includes(config.accessToken) ? { upstreamCode } : {}) });
    disconnect();
  };
  const connectionFailure = error => {
    const status = Number(error?.statusCode ?? error?.status ??
      /(?:status code|server response):?\s*(401|403|429)\b/i.exec(error?.message ?? "")?.[1]);
    if (error?.name === "TimeoutError" || error?.code === "ETIMEDOUT" ||
      error?.message === "Opening handshake has timed out") {
      finish(504, "connection", "timeout");
      return;
    }
    finish([401, 403, 429].includes(status) ? status : 502, "connection",
      status === 401 ? "authentication" : status === 429 ? "rate-limit" : "connection-failed");
  };
  let FeedResponse;
  try {
    const root = await protobuf.load(protoPath);
    FeedResponse = root.lookupType("com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse");
  } catch {
    finish(503, "startup", "missing-dependency");
    return stop;
  }
  let authorizedUrl;
  try {
    const response = await fetchImpl("https://api.upstox.com/v3/feed/market-data-feed/authorize", {
      headers: { Authorization: `Bearer ${config.accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    let body;
    try { body = await response.json(); }
    catch (error) {
      finish(error?.name === "TimeoutError" ? 504 :
        [401, 403, 429].includes(response.status) ? response.status : 502, "socket-token",
      error?.name === "TimeoutError" ? "timeout" : "invalid-response");
      return stop;
    }
    if (!response.ok) {
      finish([401, 403, 429].includes(response.status) ? response.status : 502, "socket-token",
        response.status === 401 || response.status === 403 ? "authentication" :
          response.status === 429 ? "rate-limit" : "invalid-response", brokerErrorCode(body));
      return stop;
    }
    const parsed = authorizationSchema.safeParse(body);
    if (!parsed.success) {
      finish(502, "socket-token", "invalid-response", brokerErrorCode(body));
      return stop;
    }
    authorizedUrl = parsed.data.data.authorized_redirect_uri;
  } catch (error) {
    finish(error?.name === "TimeoutError" ? 504 : 502, "socket-token",
      error?.name === "TimeoutError" ? "timeout" : "connection-failed");
    return stop;
  }
  try {
    socket = createSocket(authorizedUrl, {
      headers: { Authorization: `Bearer ${config.accessToken}`, Accept: "*/*" },
      handshakeTimeout: 10_000,
      maxPayload: 1_048_576,
    });
  }
  catch (error) { connectionFailure(error); return stop; }
  socket.on("open", () => {
    if (finished) { disconnect(); return; }
    socket.send(Buffer.from(JSON.stringify({
      guid: randomUUID(), method: "sub",
      data: { instrumentKeys: config.instruments.map(item => item.instrumentKey), mode: "ltpc" },
    })), error => {
      if (error) finish(502, "subscription", "subscription-failed");
      else if (!finished) emit({ type: "connected" });
    });
  });
  socket.on("message", data => {
    if (finished) return;
    try {
      const message = FeedResponse.toObject(FeedResponse.decode(data), { longs: String });
      for (const tick of decodeTicks(message, config.instruments)) emit(tick);
    }
    catch { finish(502, "decoding", "invalid-tick"); }
  });
  socket.on("error", connectionFailure);
  socket.on("close", () => { finish(502, "disconnected", "disconnected"); });
  socket.on("unexpected-response", async (_request, response) => {
    const status = response.statusCode;
    let body = "";
    try {
      for await (const chunk of response) {
        if (body.length + chunk.length > 16_384) { response.destroy(); break; }
        body += chunk.toString();
      }
      let upstreamCode;
      try { upstreamCode = brokerErrorCode(JSON.parse(body)); }
      catch { /* A rejected handshake may contain HTML rather than a broker JSON error. */ }
      finish([401, 403, 429].includes(status) ? status : 502, "connection",
        status === 401 ? "authentication" : status === 429 ? "rate-limit" : "connection-failed", upstreamCode);
    } catch (error) { connectionFailure({ ...error, statusCode: status }); }
  });
  return stop;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let stop;
  const emit = message => process.stdout.write(`${JSON.stringify(message)}\n`);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.once("line", async line => {
    input.close();
    try { stop = await runFeed(JSON.parse(line), emit); }
    catch { emit({ type: "error", code: 503, stage: "startup", failureType: "invalid-config" }); }
  });
  process.once("SIGTERM", () => {
    try { stop?.(); } finally { process.exit(0); }
  });
}
