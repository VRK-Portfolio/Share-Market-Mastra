"use client";

import { useEffect, useState } from "react";
import { livePriceClient } from "../../lib/upstox/live-client";
import type { LiveTick } from "../../lib/upstox/live-schemas";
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
    let unsubscribe: (() => void) | undefined;
    const timeout = setTimeout(() => {
      setResult({ key, connected: false });
      unsubscribe = livePriceClient.subscribe([{ symbol, exchange, segment }], {
        onEvent(event) {
          if (event.type === "connected") setResult({ key, connected: true });
          else if (event.type === "tick") setResult(previous => previous?.key === key && previous.tick && previous.tick.tradeTime > event.tradeTime
            ? previous : { key, connected: true, tick: event, observedAt: Date.now() });
        },
        onError(error) { setResult(previous => ({
          ...(previous?.key === key ? previous : { key }), connected: false,
          error: error.message,
        })); },
        onSessionExpired,
      });
    }, 0);
    const clock = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearTimeout(timeout); clearInterval(clock); unsubscribe?.(); };
  }, [symbol, exchange, segment, key, onSessionExpired]);

  const ageAtReceipt = current?.tick ? Date.parse(current.tick.receivedAt) - current.tick.tradeTime : Infinity;
  const fresh = !!current?.connected && ageAtReceipt >= -5000 &&
    ageAtReceipt + Math.max(0, now - (current.observedAt ?? now)) <= 60_000;
  return { ...current, fresh, reconnect: () => { livePriceClient.reconnect(); setRevision(value => value + 1); } };
}
