import { createHash } from "node:crypto";
import { z } from "zod";
import { kiteConfiguration, KiteError, kiteJson } from "./http.ts";

type Pending = { key: string; resolve: (value: unknown) => void; reject: (error: unknown) => void; signal: AbortSignal; cleanup: () => void };
type Queue = { pending: Pending[]; running: boolean; nextAt: number; limitedUntil: number };
const queues = new Map<string, Queue>();

// Coalesce simultaneous consumers and pace quote calls to Kite's 1 request/second.
export function kiteQuote(key: string, token: string, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const identity = createHash("sha256").update(`${kiteConfiguration().apiKey}:${token}`).digest("hex");
  const now = performance.now();
  for (const [id, queue] of queues) {
    if (!queue.running && !queue.pending.length && Math.max(queue.nextAt, queue.limitedUntil) <= now) queues.delete(id);
  }
  const queue = queues.get(identity) ?? { pending: [], running: false, nextAt: 0, limitedUntil: 0 };
  queues.set(identity, queue);
  if (queue.limitedUntil > now) return Promise.reject(new KiteError(429, "Kite quote rate limit is cooling down. Retry after the displayed delay.",
    undefined, Math.ceil((queue.limitedUntil - now) / 1000)));
  if (queue.pending.length >= 500) return Promise.reject(new KiteError(429, "Too many pending Kite quote requests. Wait before refreshing.", undefined, 1));
  const result = new Promise<unknown>((resolve, reject) => {
    const abort = () => {
      const index = queue.pending.indexOf(pending);
      if (index !== -1) queue.pending.splice(index, 1);
      reject(signal.reason);
    };
    const pending: Pending = { key, resolve, reject, signal, cleanup: () => signal.removeEventListener("abort", abort) };
    signal.addEventListener("abort", abort, { once: true });
    queue.pending.push(pending);
  });
  if (!queue.running) {
    queue.running = true;
    setTimeout(() => { void drain(queue, token); }, Math.max(0, queue.nextAt - performance.now()));
  }
  return result;
}

async function drain(queue: Queue, token: string) {
  const delay = queue.nextAt - performance.now();
  if (delay > 0) {
    setTimeout(() => { void drain(queue, token); }, Math.ceil(delay));
    return;
  }
  const batch = queue.pending.splice(0, 500);
  if (batch.length) {
    queue.nextAt = performance.now() + 1000;
    try {
      const params = new URLSearchParams();
      for (const key of new Set(batch.map(item => item.key))) params.append("i", key);
      const request = kiteJson(`/quote?${params}`, token, AbortSignal.timeout(15_000));
      queue.nextAt = performance.now() + 1000;
      const data = z.record(z.string(), z.unknown()).parse(await request);
      for (const item of batch) {
        if (item.signal.aborted) continue;
        if (!(item.key in data)) item.reject(new KiteError(502, "Kite did not return the selected instrument quote."));
        else item.resolve(data[item.key]);
      }
    } catch (error) {
      if (error instanceof KiteError && [401, 403, 429].includes(error.status)) {
        if (error.status === 429) queue.limitedUntil = performance.now() + (error.retryAfterSeconds ?? 60) * 1000;
        for (const item of queue.pending.splice(0)) { item.cleanup(); item.reject(error); }
      }
      for (const item of batch) item.reject(error);
    } finally { for (const item of batch) item.cleanup(); }
  }
  if (queue.pending.length) {
    setTimeout(() => { void drain(queue, token); }, Math.max(0, queue.nextAt - performance.now()));
  } else queue.running = false;
}
