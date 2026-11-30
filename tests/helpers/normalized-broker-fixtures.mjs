import { beforeEach } from "node:test";
import { parse } from "csv-parse/sync";
import { kiteAdapter } from "../../src/lib/kite/adapter.ts";
import { BrokerHttpError } from "../../src/lib/broker/client.ts";
import { InstrumentCatalogError, normalizeFnoInstruments } from "../../src/lib/broker/instruments.ts";

function parseCatalogFixture(csv) {
  return parse(csv, { columns: columns => {
    if (!["exchange", "trading_symbol", "broker_symbol", "underlying_symbol", "instrument_type", "expiry_date", "strike_price", "lot_size", "tick_size", "segment"]
      .every(name => columns.includes(name))) throw new Error("Missing fixture columns.");
    return columns;
  }, skip_empty_lines: true, bom: true });
}

export function parseInstrumentFixture(csv) {
  return normalizeFnoInstruments(parseCatalogFixture(csv));
}

function fixtureFailureDetailsFromBody(body, token) {
  if (!body || typeof body !== "object" || !("error" in body)) return {};
  const error = body.error;
  const rawMessage = typeof error === "string" ? error
    : error && typeof error === "object" && "message" in error ? error.message : undefined;
  const rawCode = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const code = typeof rawCode === "string" && /^[A-Z0-9_-]{1,64}$/i.test(rawCode) && !rawCode.includes(token)
    ? rawCode : undefined;
  const message = typeof rawMessage === "string"
    ? rawMessage.split(token).join("[redacted]").replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/[\r\n\t]+/g, " ").trim().slice(0, 500)
    : undefined;
  return { code, message };
}

async function fixtureFailureDetails(response, token) {
  if (!response.headers.get("content-type")?.toLowerCase().includes("json")) return {};
  try {
    return fixtureFailureDetailsFromBody(await response.json(), token);
  } catch {
    return { message: "Kite's error details could not be read." };
  }
}

// These regression suites exercise calculations/routes against the retained normalized
// contract. Kite's actual HTTP formats are tested separately in kite-adapter.test.mjs.
beforeEach(t => {
  t.mock.method(kiteAdapter, "catalog", async (_token, signal) => {
    const response = await fetch("https://catalog-fixtures.invalid/instruments/instrument.csv", { cache: "no-store", signal });
    if (!response.ok) throw new InstrumentCatalogError("http", response.status);
    try {
      return parseCatalogFixture(await response.text());
    } catch { throw new InstrumentCatalogError("invalid-catalog"); }
  });
  t.mock.method(kiteAdapter, "read", async (input, token, signal) => {
    const url = new URL(input);
    url.hostname = "broker-fixtures.invalid";
    const response = await fetch(url, { method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      cache: "no-store", signal });
    const resource = url.pathname.includes("candles") ? "historical candles" : url.pathname.includes("quote") ? "quote" :
      url.pathname.includes("holdings") ? "holdings" : url.pathname.includes("positions") ? "positions" : "funds";
    if (!response.ok) {
      const details = await fixtureFailureDetails(response, token);
      const retry = response.headers.get("retry-after");
      const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : retry ? Math.ceil((Date.parse(retry) - Date.now()) / 1000) : NaN;
      const retryAfterSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
      throw new BrokerHttpError(response.status,
        response.status === 429 ? `Kite rate limit reached. Retry after ${retryAfterSeconds} seconds.`
          : `Kite denied access to ${resource} (HTTP ${response.status}). ${details.code ?? ""} ${details.message ?? ""} Check your active Trading API subscription and API permissions. A successful account connection does not confirm market-data access.`,
        { ...details, resource, type: "http", ...(response.status === 429 ? { retryAfterSeconds } : {}) });
    }
    let body;
    try { body = await response.json(); } catch { throw new BrokerHttpError(502, `Kite returned invalid JSON for ${resource}.`, { type: "invalid-json", resource }); }
    if (body?.status === "FAILURE") throw new BrokerHttpError(502, `Kite returned a failed ${resource} response.`, {
      ...fixtureFailureDetailsFromBody(body, token), resource, type: "upstream-failure",
    });
    return body;
  });
});
