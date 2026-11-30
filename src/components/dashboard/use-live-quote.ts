"use client";

import { useEffect, useState } from "react";
import { subscribeKiteFeed } from "../../lib/kite/browser-feed";
import type { LiveTick } from "../../lib/broker/live-schemas";
import type { MarketAnalysis } from "../../lib/market/types";

export function useLiveQuote(data: MarketAnalysis | null, onSessionExpired: () => void) {
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [result, setResult] = useState<{
    key: string; connected: boolean; tick?: LiveTick; error?: string; observedAt?: number;
  } | null>(null);
  const symbol = data?.symbol;
  const exchange = data?.exchange;
  const segment = data?.segment ?? "CASH";
  const key = JSON.stringify([symbol, exchange, segment, revision]);
  const current = result?.key === key ? result : null;

  useEffect(() => {
    if (!symbol || !exchange) return;
    const selection = { symbol, exchange, segment };
    const controller = new AbortController();
    async function connect() {
      setResult({ key, connected: false });
      try {
        await subscribeKiteFeed([selection], controller.signal, {
          connected: () => setResult({ key, connected: true }),
          tick: event => setResult(previous => previous?.key === key && previous.tick && previous.tick.tradeTime > event.tradeTime
            ? previous : { key, connected: true, tick: event, observedAt: Date.now() }),
          error: (code, message) => {
            if (code === 401) { controller.abort(); onSessionExpired(); return; }
            setResult(previous => ({ ...(previous?.key === key ? previous : { key }), connected: false, error: message }));
          },
        });
      } catch (error) {
        if (!controller.signal.aborted) setResult((previous) => ({
          ...(previous?.key === key ? previous : { key }), connected: false,
          error: error instanceof Error ? error.message : "The Kite price stream failed.",
        }));
        controller.abort();
      }
    }
    const timeout = setTimeout(() => { void connect(); }, 0);
    const clock = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearTimeout(timeout); clearInterval(clock); controller.abort(); };
  }, [symbol, exchange, segment, key, onSessionExpired]);

  const ageAtReceipt = current?.tick ? Date.parse(current.tick.receivedAt) - current.tick.tradeTime : Infinity;
  const fresh = !!current?.connected && ageAtReceipt >= -5000 &&
    ageAtReceipt + Math.max(0, now - (current.observedAt ?? now)) <= 60_000;
  return { ...current, fresh, reconnect: () => setRevision((value) => value + 1) };
}
