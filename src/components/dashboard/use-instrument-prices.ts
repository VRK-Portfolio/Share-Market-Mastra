"use client";

import { useEffect, useState } from "react";
import { livePriceClient } from "../../lib/upstox/live-client";
import type { FeedSelection, LiveTick } from "../../lib/upstox/live-schemas";
import { livePriceKey } from "../../lib/market/live-prices";
import type { ObservedPrice } from "../../lib/market/live-prices";

export function useInstrumentPrices(instruments: FeedSelection[], connected: boolean, onSessionExpired: () => void, publishIntervalMs = 0) {
  const [revision, setRevision] = useState(0);
  const selections = [...new Map(instruments.map((item) => [livePriceKey(item), item])).values()]
    .sort((a, b) => livePriceKey(a).localeCompare(livePriceKey(b)));
  const key = JSON.stringify(selections);
  const [result, setResult] = useState<{
    key: string; prices: Record<string, ObservedPrice>; errors: Record<string, string>;
  } | null>(null);

  useEffect(() => {
    if (!connected) return;
    const stocks: FeedSelection[] = JSON.parse(key);
    if (!stocks.length) return;
    let unsubscribe: (() => void) | undefined;
    const pending: Record<string, ObservedPrice> = {};
    function publish(prices: Record<string, ObservedPrice>) {
      setResult(previous => {
        if (previous?.key !== key) return previous;
        const next = { ...previous.prices };
        for (const [identity, tick] of Object.entries(prices)) {
          if ((next[identity]?.tradeTime ?? 0) <= tick.tradeTime) next[identity] = tick;
        }
        return { ...previous, prices: next };
      });
    }
    const publisher = publishIntervalMs > 0 ? setInterval(() => {
      if (!Object.keys(pending).length) return;
      const batch = { ...pending };
      for (const identity of Object.keys(pending)) delete pending[identity];
      publish(batch);
    }, publishIntervalMs) : undefined;
    const timer = setTimeout(() => {
      setResult({ key, prices: {}, errors: {} });
      unsubscribe = livePriceClient.subscribe(stocks, {
        onEvent(event) {
          const identity = livePriceKey(event);
          if (event.type === "connected") {
            setResult(previous => {
              if (previous?.key !== key) return previous;
              const errors = { ...previous.errors };
              delete errors[identity];
              return { ...previous, errors };
            });
          }
          if (event.type !== "tick") return;
          const tick: LiveTick = event;
          const observed = { ...tick, observedAt: Date.now() };
          if (publishIntervalMs > 0) {
            if ((pending[identity]?.tradeTime ?? 0) <= tick.tradeTime) pending[identity] = observed;
          } else publish({ [identity]: observed });
        },
        onError(error, affected) {
          const identities = new Set(affected.map(livePriceKey));
          for (const identity of identities) delete pending[identity];
          setResult(previous => previous?.key !== key ? previous : {
            ...previous,
            prices: Object.fromEntries(Object.entries(previous.prices).filter(([identity]) => !identities.has(identity))),
            errors: { ...previous.errors, ...Object.fromEntries([...identities].map(identity => [identity, error.message])) },
          });
        },
        onSessionExpired,
      });
    }, 0);
    return () => { clearTimeout(timer); if (publisher) clearInterval(publisher); unsubscribe?.(); };
  }, [key, connected, onSessionExpired, revision, publishIntervalMs]);

  const current = connected && result?.key === key ? result : null;
  return {
    prices: current?.prices ?? {}, error: [...new Set(Object.values(current?.errors ?? {}))].join(" "),
    reconnect: () => { livePriceClient.reconnect(); setRevision(value => value + 1); },
  };
}
