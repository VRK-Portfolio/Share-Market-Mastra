"use client";

import { z } from "zod";
import { feedInstrumentSchema } from "../broker/live-schemas.ts";
import type { FeedSelection, LiveTick } from "../broker/live-schemas.ts";
import { decodeKiteTicks } from "./ticks.ts";

const connectionSchema = z.object({
  apiKey: z.string().min(1), accessToken: z.string().min(1),
  instruments: z.array(feedInstrumentSchema).min(1).max(50),
});
type Listener = {
  instruments: z.infer<typeof feedInstrumentSchema>[];
  connected: () => void; tick: (tick: LiveTick) => void; error: (code: number, message: string) => void;
};
const listeners = new Set<Listener>();
let socket: WebSocket | undefined;
let credentials: { apiKey: string; accessToken: string } | undefined;
let reconnect: ReturnType<typeof setTimeout> | undefined;
let watchdog: ReturnType<typeof setInterval> | undefined;
let attempts = 0;
let lastMessage = 0;
function tokens() { return [...new Set([...listeners].flatMap(listener => listener.instruments.map(item => Number(item.exchangeToken))))]; }
function report(code: number, message: string) { for (const listener of listeners) listener.error(code, message); }
function subscribeTokens(values: number[]) {
  if (!values.length || socket?.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ a: "subscribe", v: values }));
  socket.send(JSON.stringify({ a: "mode", v: ["full", values] }));
}
function releaseSocket() {
  if (reconnect) clearTimeout(reconnect);
  if (watchdog) clearInterval(watchdog);
  reconnect = undefined; watchdog = undefined;
  const previous = socket;
  socket = undefined;
  previous?.close();
}
function open() {
  if (!listeners.size || !credentials || socket || reconnect) return;
  const url = new URL("wss://ws.kite.trade");
  url.search = new URLSearchParams({ api_key: credentials.apiKey, access_token: credentials.accessToken }).toString();
  const ws = new WebSocket(url.toString());
  socket = ws;
  ws.binaryType = "arraybuffer";
  lastMessage = Date.now();
  ws.onopen = () => {
    if (socket !== ws) return;
    lastMessage = Date.now();
    subscribeTokens(tokens());
    for (const listener of listeners) listener.connected();
  };
  ws.onmessage = event => {
    if (socket !== ws) return;
    lastMessage = Date.now();
    try {
      if (typeof event.data === "string") {
        const message: unknown = JSON.parse(event.data);
        if (message && typeof message === "object" && "type" in message && message.type === "error") {
          report(403, "Kite denied the price subscription. Check Connect subscription and account permissions.");
          releaseSocket();
        }
        return;
      }
      if (!(event.data instanceof ArrayBuffer)) throw new Error("Unexpected Kite frame type.");
      const ticks = decodeKiteTicks(event.data);
      attempts = 0;
      for (const tick of ticks) {
        for (const listener of listeners) {
          const instrument = listener.instruments.find(item => Number(item.exchangeToken) === tick.instrumentToken);
          if (!instrument) continue;
          listener.tick({
            type: "tick", symbol: instrument.symbol, exchange: instrument.exchange, segment: instrument.segment,
            price: tick.price, tradeTime: tick.tradeTime, receivedAt: new Date().toISOString(),
            // This marker requests a fresh server-side broker quote; it is not a trusted client price.
            ...(instrument.instrumentType === "IDX" ? {} : { paperQuoteProof: "kite:verify-rest" }),
          });
        }
      }
    } catch {
      report(502, "Kite returned invalid streaming data. Reconnect the price feed.");
      releaseSocket();
    }
  };
  ws.onerror = () => { if (socket === ws) report(502, "Kite WebSocket connection failed. Check your connection, daily login and API subscription."); };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = undefined;
    if (watchdog) clearInterval(watchdog);
    watchdog = undefined;
    report(502, "Kite stream disconnected; reconnecting. Prices are not fresh until a new trade arrives.");
    if (listeners.size && ++attempts <= 8) reconnect = setTimeout(() => { reconnect = undefined; open(); }, Math.min(30_000, 1000 * 2 ** (attempts - 1)));
  };
  watchdog = setInterval(() => { if (socket === ws && Date.now() - lastMessage > 30_000) ws.close(); }, 5000);
}
export async function subscribeKiteFeed(selections: FeedSelection[], signal: AbortSignal, callbacks: Omit<Listener, "instruments">) {
  let listener: Listener | undefined;
  const cleanup = () => {
    if (!listener) return;
    const before = tokens();
    listeners.delete(listener);
    const remaining = new Set(tokens());
    const removed = before.filter(value => !remaining.has(value));
    if (removed.length && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ a: "unsubscribe", v: removed }));
    if (!listeners.size) { releaseSocket(); credentials = undefined; }
  };
  signal.addEventListener("abort", cleanup, { once: true });
  try {
    const identities = selections.map(({ symbol, exchange, segment }) => ({ symbol, exchange, segment }));
    const response = await fetch(`/api/kite/stream?${new URLSearchParams({ instruments: JSON.stringify(identities) })}`,
      { cache: "no-store", signal });
    if (signal.aborted) return;
    if (!response.ok) {
      const body: unknown = await response.json();
      callbacks.error(response.status, body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "Unable to authorize Kite streaming.");
      return;
    }
    const data = connectionSchema.parse(await response.json());
    const requested = new Set(selections.map(item => JSON.stringify([item.symbol, item.exchange, item.segment])));
    const authorized = new Set(data.instruments.map(item => JSON.stringify([item.symbol, item.exchange, item.segment])));
    if (data.instruments.length !== requested.size || authorized.size !== requested.size ||
      [...authorized].some(identity => !requested.has(identity))) {
      throw new Error("Kite authorization did not match the requested instruments.");
    }
    if (signal.aborted) return;
    if (credentials && (credentials.apiKey !== data.apiKey || credentials.accessToken !== data.accessToken)) {
      report(401, "Kite account changed. Reload the terminal.");
      releaseSocket(); listeners.clear();
    }
    const before = new Set(tokens());
    credentials = { apiKey: data.apiKey, accessToken: data.accessToken };
    listener = { ...callbacks, instruments: data.instruments };
    listeners.add(listener);
    if (socket?.readyState === WebSocket.OPEN) {
      subscribeTokens(tokens().filter(value => !before.has(value)));
      callbacks.connected();
    } else open();
  } catch (error) {
    cleanup();
    listener = undefined;
    if (!signal.aborted) callbacks.error(502, error instanceof Error ? error.message : "Unable to start Kite streaming.");
  } finally { if (!listener) signal.removeEventListener("abort", cleanup); }
}
if (typeof window !== "undefined") window.addEventListener("kite-disconnect", () => {
  report(401, "Kite disconnected.");
  listeners.clear(); releaseSocket(); credentials = undefined;
});
