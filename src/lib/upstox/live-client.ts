import { LiveEventDecoder } from "./live-schemas.ts";
import type { FeedSelection, LiveEvent } from "./live-schemas.ts";
import { livePriceKey } from "../market/live-prices.ts";

type Listener = {
  onEvent: (event: LiveEvent) => void;
  onError: (error: Error, affected: FeedSelection[]) => void;
  onSessionExpired: () => void;
};
type Subscription = { selections: FeedSelection[]; identities: Set<string>; listener: Listener };
type Connection = {
  key: string;
  controllers: AbortController[];
  events: Map<string, LiveEvent>;
  errors: Map<string, Error>;
};

export function createLivePriceClient(fetchImpl: typeof fetch = globalThis.fetch) {
  const subscriptions = new Set<Subscription>();
  let active: Connection | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function notifyError(connection: Connection, group: FeedSelection[], error: Error) {
    if (active !== connection) return;
    const identities = new Set(group.map(livePriceKey));
    for (const identity of identities) {
      connection.events.delete(identity);
      connection.errors.set(identity, error);
    }
    for (const subscription of subscriptions) {
      const affected = subscription.selections.filter(item => identities.has(livePriceKey(item)));
      if (affected.length) subscription.listener.onError(error, affected);
    }
  }

  function notifyEvent(connection: Connection, event: LiveEvent) {
    const identity = livePriceKey(event);
    connection.events.set(identity, event);
    connection.errors.delete(identity);
    for (const subscription of subscriptions) {
      if (subscription.identities.has(identity)) subscription.listener.onEvent(event);
    }
  }

  function expireSession(connection: Connection) {
    connection.events.clear();
    for (const controller of connection.controllers) controller.abort();
    for (const callback of new Set([...subscriptions].map(item => item.listener.onSessionExpired))) callback();
  }

  async function connect(connection: Connection, group: FeedSelection[]) {
    const controller = new AbortController();
    connection.controllers.push(controller);
    const identities = new Set(group.map(livePriceKey));
    try {
      const query = new URLSearchParams({ instruments: JSON.stringify(group) });
      const response = await fetchImpl(`/api/upstox/stream?${query}`, { cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted || active !== connection) return;
      if (response.status === 401) { expireSession(connection); return; }
      if (!response.ok) {
        const body: unknown = await response.json();
        throw new Error(body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error : "Unable to connect to Upstox streaming.");
      }
      if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
        throw new Error("The Upstox price stream is unavailable.");
      }
      const reader = response.body.getReader();
      const text = new TextDecoder();
      const decoder = new LiveEventDecoder();
      try {
        while (!controller.signal.aborted) {
          const chunk = await reader.read();
          if (controller.signal.aborted || active !== connection) return;
          if (chunk.done) throw new Error("The Upstox stream disconnected. Reconnect the feed.");
          for (const event of decoder.push(text.decode(chunk.value, { stream: true }))) {
            if (!identities.has(livePriceKey(event))) throw new Error("The Upstox stream returned an unexpected instrument.");
            if (event.type === "error") {
              if (event.code === 401) { expireSession(connection); return; }
              throw new Error(event.error);
            }
            if (event.type === "connected") {
              for (const selection of group) notifyEvent(connection, { ...selection, type: "connected" });
            } else notifyEvent(connection, event);
          }
        }
      } finally {
        try { await reader.cancel(); }
        finally { reader.releaseLock(); }
      }
    } catch (error) {
      if (!controller.signal.aborted) notifyError(connection, group,
        error instanceof Error ? error : new Error("The Upstox price stream failed."));
    }
  }

  function reconcile() {
    timer = undefined;
    const selections = [...new Map([...subscriptions].flatMap(item => item.selections)
      .map(item => [livePriceKey(item), item])).values()]
      .sort((a, b) => livePriceKey(a).localeCompare(livePriceKey(b)));
    const key = JSON.stringify(selections);
    if (active?.key === key) return;
    for (const controller of active?.controllers ?? []) controller.abort();
    active = undefined;
    if (!selections.length) return;
    const connection: Connection = { key, controllers: [], events: new Map(), errors: new Map() };
    active = connection;
    if (selections.length > 100) {
      notifyError(connection, selections, new Error("This workspace exceeds 100 live instruments across two Upstox feeds. Reduce the watched instruments."));
      return;
    }
    for (let offset = 0; offset < selections.length; offset += 50) void connect(connection, selections.slice(offset, offset + 50));
  }

  function schedule() {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(reconcile, 25);
  }

  return {
    subscribe(selections: FeedSelection[], listener: Listener) {
      const subscription = { selections, identities: new Set(selections.map(livePriceKey)), listener };
      subscriptions.add(subscription);
      for (const selection of selections) {
        const identity = livePriceKey(selection);
        const event = active?.events.get(identity);
        if (event) listener.onEvent(event);
        const error = active?.errors.get(identity);
        if (error) listener.onError(error, [selection]);
      }
      schedule();
      return () => { subscriptions.delete(subscription); schedule(); };
    },
    reconnect() {
      for (const controller of active?.controllers ?? []) controller.abort();
      active = undefined;
      schedule();
    },
  };
}

export const livePriceClient = createLivePriceClient();
