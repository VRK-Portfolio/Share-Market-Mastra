"use client";

import { useEffect, useState } from "react";
import { subscribeKiteFeed } from "../../lib/kite/browser-feed";
import type { FeedSelection, LiveTick } from "../../lib/broker/live-schemas";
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
    const controller = new AbortController();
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
    async function connect(group: typeof stocks, groupId: string) {
      const identities = new Set(group.map(livePriceKey));
      try {
        await subscribeKiteFeed(group, controller.signal, {
          connected: () => setResult(previous => {
            if (previous?.key !== key) return previous;
            const errors = { ...previous.errors }; delete errors[groupId];
            return { ...previous, errors };
          }),
          tick: (tick: LiveTick) => {
              const identity = livePriceKey(tick);
              const observedAt = Date.now();
              const observed = { ...tick, observedAt };
              if (publishIntervalMs > 0) {
                if ((pending[identity]?.tradeTime ?? 0) <= tick.tradeTime) pending[identity] = observed;
              } else publish({ [identity]: observed });
          },
          error: (code, message) => {
            if (code === 401) { controller.abort(); onSessionExpired(); return; }
            for (const identity of identities) delete pending[identity];
            setResult(previous => previous?.key !== key ? previous : {
              ...previous, prices: Object.fromEntries(Object.entries(previous.prices).filter(([identity]) => !identities.has(identity))),
              errors: { ...previous.errors, [groupId]: message },
            });
          },
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        for (const identity of identities) delete pending[identity];
        setResult((previous) => previous?.key !== key ? previous : {
          ...previous,
          prices: Object.fromEntries(Object.entries(previous.prices).filter(([identity]) => !identities.has(identity))),
          errors: { ...previous.errors, [groupId]: error instanceof Error ? error.message : "Live instrument prices failed." },
        });
      }
    }
    const timer = setTimeout(() => {
      setResult({ key, prices: {}, errors: {} });
      for (let offset = 0; offset < stocks.length; offset += 50) void connect(stocks.slice(offset, offset + 50), String(offset));
    }, 0);
    return () => { clearTimeout(timer); if (publisher) clearInterval(publisher); controller.abort(); };
  }, [key, connected, onSessionExpired, revision, publishIntervalMs]);

  const current = connected && result?.key === key ? result : null;
  return {
    prices: current?.prices ?? {}, error: Object.values(current?.errors ?? {}).join(" "),
    reconnect: () => setRevision((value) => value + 1),
  };
}
