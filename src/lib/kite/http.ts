import { z } from "zod";

export class KiteError extends Error {
  readonly status: number;
  readonly errorType?: string;
  readonly retryAfterSeconds?: number;
  constructor(status: number, message: string, errorType?: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.errorType = errorType;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
export function kiteConfiguration() {
  const apiKey = process.env.KITE_API_KEY?.trim();
  const apiSecret = process.env.KITE_API_SECRET?.trim();
  if (!apiKey || !apiSecret) throw new KiteError(503, "Configure KITE_API_KEY and KITE_API_SECRET on the server, then reconnect Kite.");
  return { apiKey, apiSecret };
}
export function kiteHeaders(token: string) {
  return { Accept: "application/json", "X-Kite-Version": "3", Authorization: `token ${kiteConfiguration().apiKey}:${token}` };
}
const failureSchema = z.object({ status: z.literal("error"), message: z.string(), error_type: z.string().optional() });
export function kiteApiError(response: Response, body: unknown, token: string) {
  const error = failureSchema.safeParse(body);
  const raw = error.success ? error.data.message : `Kite request failed (HTTP ${response.status}).`;
  const secrets = [token, process.env.KITE_API_SECRET, process.env.KITE_API_KEY].filter((value): value is string => !!value);
  const message = secrets.reduce((text, value) => text.split(value).join("[redacted]"), raw).replace(/[\r\n\t]+/g, " ").slice(0, 400);
  const type = error.success ? error.data.error_type : undefined;
  const safeType = type && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(type) && !secrets.some(secret => type.includes(secret)) ? type : undefined;
  const retry = response.headers.get("retry-after");
  const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : retry ? Math.ceil((Date.parse(retry) - Date.now()) / 1000) : NaN;
  return new KiteError(type === "TokenException" ? 401 : response.ok ? 502 : response.status,
    response.status === 429 ? `Kite rate limit reached. ${message}` : message, safeType,
    response.status === 429 ? Number.isFinite(seconds) && seconds > 0 ? seconds : 60 : undefined);
}
export async function kiteJson(path: string | URL, token: string, signal: AbortSignal, form?: URLSearchParams): Promise<unknown> {
  const url = new URL(path, "https://api.kite.trade");
  if (url.origin !== "https://api.kite.trade") throw new Error("Invalid Kite API origin.");
  const response = await fetch(url, {
    method: form ? "POST" : "GET", headers: { ...kiteHeaders(token), ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    ...(form ? { body: form.toString() } : {}), signal, cache: "no-store",
  });
  let body: unknown;
  try { body = await response.json(); } catch {
    throw new KiteError(response.status === 401 || response.status === 403 ? response.status : 502, "Kite returned an unreadable response. Check the broker before retrying an order.");
  }
  if (!response.ok || failureSchema.safeParse(body).success) throw kiteApiError(response, body, token);
  return z.object({ status: z.literal("success"), data: z.unknown() }).parse(body).data;
}

export function kiteTimestamp(value: string) {
  const iso = value.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const result = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}+05:30`);
  if (!Number.isFinite(result)) throw new Error("Kite returned an invalid exchange timestamp.");
  return result;
}
