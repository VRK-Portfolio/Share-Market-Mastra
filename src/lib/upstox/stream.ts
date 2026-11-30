import childProcess from "node:child_process";
import { resolve } from "node:path";
import { workerMessageSchema } from "./live-schemas.ts";
import type { FeedDiagnostic, FeedInstrument } from "./live-schemas.ts";
import { signExecutionQuote } from "../paper/execution-quote.ts";

export class UpstoxFeedError extends Error {
  readonly status: number;
  readonly diagnostic: FeedDiagnostic;
  constructor(status: number, diagnostic: FeedDiagnostic = {}) {
    const hint = diagnostic.failureType === "tls" ? " The Node worker could not verify Upstox's TLS connection."
      : diagnostic.stage === "socket-token" ? " Upstox feed authorization failed."
      : diagnostic.stage === "connection" ? " The Upstox WebSocket connection failed."
      : diagnostic.stage === "subscription" ? " Upstox could not start the selected price subscription."
      : diagnostic.stage === "decoding" ? " Upstox returned a price tick the worker could not validate."
      : "";
    super((status === 401 ? "Your Upstox session expired. Connect again."
      : status === 403 ? "Upstox rejected the feed request. Close other API feed clients, reconnect Upstox, and check your app's market-data access."
      : status === 429 ? "Upstox's feed request or connection limit was reached. Close other API feed clients and retry later."
      : status === 503 ? "Upstox streaming is not configured. Install the project's npm dependencies."
      : status === 504 ? "The Upstox streaming connection timed out. Reconnect the feed."
      : "The Upstox price stream failed. Reconnect the feed; snapshot data remains available.") + hint +
      (diagnostic.upstreamCode ? ` Broker code: ${diagnostic.upstreamCode}.` : ""));
    this.status = status;
    this.diagnostic = diagnostic;
  }
}

export function startUpstoxFeed(token: string, selection: FeedInstrument | FeedInstrument[], signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const instruments = Array.isArray(selection) ? selection : [selection];
  if (!instruments.length || instruments.length > 50) return Promise.reject(new UpstoxFeedError(502));
  const instrument = instruments[0];
  if (signal.aborted) return Promise.reject(new UpstoxFeedError(499));
  return new Promise((resolveStream, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let ready = false;
    let finished = false;
    let buffer = "";
    let worker: ReturnType<typeof childProcess.spawn>;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const encoder = new TextEncoder();
    const identity = { symbol: instrument.symbol, exchange: instrument.exchange, segment: instrument.segment };
    const stream = new ReadableStream<Uint8Array>({
      start(value) { controller = value; },
      cancel() { finish(undefined, true); },
    });

    function send(message: object) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(message)}\n\n`));
    }
    function finish(error?: UpstoxFeedError, canceled = false) {
      if (finished) return;
      finished = true;
      clearTimeout(startup);
      if (heartbeat) clearInterval(heartbeat);
      signal.removeEventListener("abort", abort);
      if (error && error.status !== 499) console.error("Upstox streaming stopped.", { status: error.status, ...error.diagnostic });
      if (!ready) reject(error ?? new UpstoxFeedError(499));
      else if (error && error.status !== 499 && !canceled) send({ ...identity, ...error.diagnostic, type: "error", code: error.status, error: error.message });
      if (!canceled) controller.close();
      if (worker && worker.exitCode === null) {
        worker.kill("SIGTERM");
        killTimer = setTimeout(() => {
          if (worker.exitCode === null) worker.kill("SIGKILL");
        }, 3000);
        killTimer.unref();
      }
    }
    function abort() { finish(new UpstoxFeedError(499)); }
    const startup = setTimeout(() => finish(new UpstoxFeedError(504)), 25_000);
    startup.unref();
    signal.addEventListener("abort", abort, { once: true });
    try {
      worker = childProcess.spawn(/* turbopackIgnore: true */ process.execPath, [resolve("scripts/upstox/feed.mjs")], {
        stdio: ["pipe", "pipe", "ignore"],
        env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
      });
      worker.once("error", () => finish(new UpstoxFeedError(503)));
      worker.once("close", () => {
        if (killTimer) clearTimeout(killTimer);
        if (!finished) finish(new UpstoxFeedError(502));
      });
      worker.stdin?.on("error", () => finish(new UpstoxFeedError(502)));
      worker.stdout?.setEncoding("utf8");
      worker.stdout?.on("data", (chunk: string) => {
        if (finished) return;
        buffer += chunk;
        if (buffer.length > 65_536) { finish(new UpstoxFeedError(502)); return; }
        let boundary = buffer.indexOf("\n");
        while (boundary !== -1 && !finished) {
          const line = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 1);
          try {
            const message = workerMessageSchema.parse(JSON.parse(line));
            if (message.type === "error") {
              finish(new UpstoxFeedError(message.code, {
                stage: message.stage, failureType: message.failureType,
                upstreamCode: message.upstreamCode?.includes(token) ? undefined : message.upstreamCode,
              }));
              return;
            }
            if (message.type === "connected") {
              if (!ready) {
                ready = true;
                clearTimeout(startup);
                send({ ...identity, type: "connected" });
                resolveStream(stream);
                heartbeat = setInterval(() => {
                  if (!finished) {
                    if ((controller.desiredSize ?? 0) <= -32) finish(new UpstoxFeedError(502));
                    else controller.enqueue(encoder.encode(": keepalive\n\n"));
                  }
                }, 15_000);
                heartbeat.unref();
              }
            } else if (ready) {
              if ((controller.desiredSize ?? 0) <= -32) { finish(new UpstoxFeedError(502)); return; }
              const source = message.subscription === undefined
                ? (instruments.length === 1 ? instrument : undefined) : instruments[message.subscription];
              if (!source) { finish(new UpstoxFeedError(502, { stage: "decoding", failureType: "invalid-tick" })); return; }
              const paperQuoteProof = source.segment === "CASH" && source.instrumentType === "EQ" ||
                source.segment === "FNO" && ["FUT", "CE", "PE"].includes(source.instrumentType)
                ? signExecutionQuote(token, {
                  symbol: source.symbol, exchange: source.exchange, segment: source.segment,
                  price: message.price, tradeTime: message.tradeTime,
                }) : undefined;
              send({ symbol: source.symbol, exchange: source.exchange, segment: source.segment,
                type: "tick", price: message.price, tradeTime: message.tradeTime,
                receivedAt: new Date().toISOString(), paperQuoteProof });
            }
          } catch {
            finish(new UpstoxFeedError(502));
          }
          boundary = buffer.indexOf("\n");
        }
      });
      worker.stdin?.end(JSON.stringify({ accessToken: token,
        ...(Array.isArray(selection) ? { instruments } : instrument) }) + "\n");
    } catch {
      finish(new UpstoxFeedError(503));
    }
  });
}
