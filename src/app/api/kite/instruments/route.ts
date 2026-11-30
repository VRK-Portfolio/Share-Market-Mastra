import { brokerErrorResponse, requireBrokerSession } from "../../../../lib/broker/client.ts";
import { KiteError } from "../../../../lib/kite/http.ts";
import { currentIstDate, getFnoInstruments, InstrumentCatalogError, searchCashInstruments } from "../../../../lib/broker/instruments.ts";
import { cashInstrumentSearchSchema, instrumentSearchSchema } from "../../../../lib/broker/instrument-schemas.ts";
import type { FnoInstrument } from "../../../../lib/broker/instrument-schemas.ts";
import { sessionResponseHeaders } from "../../../../lib/broker/session.ts";

export const maxDuration = 60;

function catalogErrorResponse(error: unknown, segment: "CASH" | "FNO") {
  if (error instanceof KiteError) return brokerErrorResponse(error, "Kite instrument catalog access failed.");
  const catalogError = error instanceof InstrumentCatalogError ? error : null;
  const status = catalogError?.failureType === "timeout" ? 504 : 502;
  const diagnostics = {
    stage: catalogError?.stage ?? "catalog search",
    failureType: catalogError?.failureType ?? "request-failed",
    ...(catalogError?.upstreamStatus !== undefined ? { upstreamStatus: catalogError.upstreamStatus } : {}),
  };
  console.error(`Unable to load the Kite ${segment} instrument catalog.`, diagnostics);
  return Response.json({
    error: catalogError?.message ?? "Unable to search Kite's instrument catalog. Retry the stock or contract search.",
    ...diagnostics,
  }, { status, headers: sessionResponseHeaders });
}

export async function GET(request: Request) {
  const token = requireBrokerSession(request);
  if (token instanceof Response) return token;
  const params = new URL(request.url).searchParams;
  const segment = params.get("segment") ?? "FNO";
  if (segment === "CASH") {
    const parsed = cashInstrumentSearchSchema.safeParse({
      segment, q: params.get("q"), exchange: params.get("exchange") ?? undefined,
      page: params.get("page") ?? undefined,
    });
    if (!parsed.success) return Response.json({
      error: "Enter at least two stock-name or symbol characters and a valid exchange and page.",
    }, { status: 400, headers: sessionResponseHeaders });
    try {
      const { q, exchange, page } = parsed.data;
      const matches = await searchCashInstruments(q, exchange, request.signal, token);
      const pageSize = 30;
      return Response.json({
        segment, q, exchange, instruments: matches.slice((page - 1) * pageSize, page * pageSize),
        total: matches.length, page, pageSize, hasMore: page * pageSize < matches.length,
      }, { headers: sessionResponseHeaders });
    } catch (error) {
      return catalogErrorResponse(error, "CASH");
    }
  }
  const parsed = instrumentSearchSchema.safeParse({
    segment,
    q: params.get("q"), exchange: params.get("exchange") ?? undefined,
    type: params.get("type") ?? undefined, expiry: params.get("expiry") || undefined,
    strike: params.get("strike") || undefined, page: params.get("page") ?? undefined,
  });
  if (!parsed.success) return Response.json({
    error: "Enter at least two search characters and valid exchange, contract type, expiry, strike and page filters.",
  }, { status: 400, headers: sessionResponseHeaders });
  try {
    const { q, exchange, type, expiry, strike, page } = parsed.data;
    const today = currentIstDate();
    const relevance = (instrument: FnoInstrument) => {
      const symbols = [instrument.underlying, instrument.tradingSymbol, instrument.brokerSymbol.toUpperCase()];
      return symbols.some(value => value === q) ? 0 : symbols.some(value => value.startsWith(q)) ? 1 : 2;
    };
    const matches = (await getFnoInstruments(request.signal, token)).filter((instrument) =>
      instrument.exchange === exchange && instrument.expiry >= today &&
      (type === "ALL" || instrument.instrumentType === type) &&
      (!expiry || instrument.expiry === expiry) &&
      (strike === undefined || instrument.strikePrice === strike) &&
      [instrument.underlying, instrument.tradingSymbol, instrument.brokerSymbol.toUpperCase()].some((value) => value.includes(q)))
      .sort((a, b) => relevance(a) - relevance(b) || a.underlying.localeCompare(b.underlying) || a.expiry.localeCompare(b.expiry) ||
        a.instrumentType.localeCompare(b.instrumentType) || (a.strikePrice ?? 0) - (b.strikePrice ?? 0));
    const pageSize = 30;
    return Response.json({
      instruments: matches.slice((page - 1) * pageSize, page * pageSize),
      total: matches.length, page, pageSize, hasMore: page * pageSize < matches.length,
    }, { headers: sessionResponseHeaders });
  } catch (error) {
    return catalogErrorResponse(error, "FNO");
  }
}
