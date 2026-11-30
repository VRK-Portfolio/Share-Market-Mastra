import { parse } from "csv-parse/sync";
import { marketMoversUniverse } from "../src/lib/market/market-movers.ts";

export const catalogUrl = "https://assets.upstox.com/market-quote/instruments/exchange/complete.json.gz";
export const fixtureKey = (symbol, exchange = "NSE", segment = "CASH", type = "EQ") =>
  `${exchange}_${segment === "FNO" ? "FO" : type === "IDX" ? "INDEX" : "EQ"}|${symbol}`;
export function fixtureSymbol(input) {
  const url = new URL(input);
  const key = url.searchParams.get("instrument_key") ??
    decodeURIComponent(url.pathname.split("/").find(part => part.includes("%7C") || part.includes("|")) ?? "");
  return key.split("|")[1];
}
export function catalogFixture(csv) {
  const rows = parse(csv, { columns: true, skip_empty_lines: true, bom: true });
  return rows.map((row, index) => ({
    exchange: row.exchange, segment: `${row.exchange}_${row.segment === "FNO" ? "FO" : row.instrument_type === "IDX" ? "INDEX" : "EQ"}`,
    trading_symbol: row.trading_symbol, instrument_type: row.instrument_type === "IDX" ? "INDEX" : row.instrument_type,
    instrument_key: fixtureKey(row.trading_symbol, row.exchange, row.segment, row.instrument_type),
    exchange_token: row.exchange_token || String(index + 1), name: row.name || undefined, isin: row.isin || undefined,
    lot_size: Number(row.lot_size || 1), tick_size: Number(row.tick_size || 0.05) * 100,
    ...(row.segment === "FNO" ? {
      expiry: Date.parse(`${row.expiry_date}T15:30:00+05:30`), strike_price: Math.max(0, Number(row.strike_price || 0)),
      underlying_symbol: row.underlying_symbol,
      underlying_key: (() => {
        const aliases = { MIDCPNIFTY: "NIFTYMIDSELECT", NIFTYNXT50: "NIFTYJR" };
        const matches = rows.filter(item => item.exchange === row.exchange && item.segment === "CASH" &&
          item.trading_symbol === (aliases[row.underlying_symbol] ?? row.underlying_symbol));
        return matches.length === 1 ? fixtureKey(matches[0].trading_symbol, row.exchange, "CASH", matches[0].instrument_type) : undefined;
      })(),
    } : {}),
  }));
}
const symbols = [...new Set([...marketMoversUniverse, "TESTEQ", "KALYANKJIL", "BLSPOLY", "M&M", "TESTINDEX", "BSEINDEX"])];
const defaultCatalog = symbols.flatMap(symbol => ["NSE", "BSE"].map(exchange => ({
  exchange, segment: `${exchange}_EQ`, trading_symbol: symbol, instrument_type: "EQ",
  instrument_key: fixtureKey(symbol, exchange), exchange_token: "123", lot_size: 1, tick_size: 5,
})));

// Older regression cases use normalized app fixtures. Convert only at the mocked network
// boundary so production receives Upstox-shaped responses, never compatibility fallbacks.
async function providerResponse(response, input) {
  const url = new URL(input);
  if (!(response instanceof Response) || !response.ok) return response;
  const text = await response.clone().text();
  let body;
  try { body = JSON.parse(text); } catch { body = undefined; }
  if (url.href === catalogUrl) {
    if (text.startsWith("exchange,")) return Response.json(catalogFixture(text));
    if (body?.status === "SUCCESS") return Response.json(defaultCatalog);
    return response;
  }
  if (body?.status !== "SUCCESS") return response;
  const payload = body.payload;
  if (url.pathname === "/v2/market-quote/quotes") {
    const key = url.searchParams.get("instrument_key");
    const ohlc = typeof payload?.ohlc === "string"
      ? JSON.parse(payload.ohlc.replace(/([{,]\s*)(open|high|low|close)\s*:/g, '$1"$2":')) : payload?.ohlc;
    return Response.json({ status: "success", data: { [key]: {
      ...payload, instrument_token: key, ohlc, net_change: payload?.day_change, oi: payload?.open_interest,
    } } });
  }
  if (url.pathname.includes("/historical-candle")) return Response.json({
    status: "success", data: { candles: payload?.candles?.filter(row => {
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const at = typeof row[0] === "number" ? row[0] * 1000 : Date.parse(row[0]);
      if (!Number.isFinite(at)) return true;
      const date = new Date(at + 330 * 60_000).toISOString().slice(0, 10);
      return url.pathname.includes("/intraday/") ? date === today :
        !url.pathname.includes("/days/") ? date !== today : true;
    }) },
  });
  if (url.pathname === "/v2/user/profile") return Response.json({
    status: "success", data: payload ? { user_id: payload.vendor_user_id, is_active: true } : undefined,
  });
  if (url.pathname.includes("/portfolio/")) {
    const list = payload?.holdings ?? payload?.positions;
    return Response.json({ status: "success", data: list?.map(row => ({
      ...row, cnc_used_quantity: row.cnc_used_quantity ?? 0,
      ...(payload?.positions ? { instrument_token: fixtureKey(row.trading_symbol, row.exchange, row.segment ?? "CASH"),
        product: row.product === "MIS" ? "I" : ["CNC", "NRML"].includes(row.product) ? "D" : row.product,
        average_price: row.net_price, buy_price: row.net_price, sell_price: row.net_price, realised: row.realised_pnl } : {}),
    })) });
  }
  if (url.pathname === "/v3/order/place") return Response.json({
    status: "success", data: payload?.upstox_order_id ? { order_ids: [payload.upstox_order_id] } : payload,
  });
  if (url.pathname === "/v2/order/details") return Response.json({
    status: "success", data: { order_id: payload?.upstox_order_id, status: payload?.order_status, tag: payload?.order_reference_id },
  });
  return response;
}
export function brokerMock(t, implementation, useDefaultCatalog = false) {
  const wrap = callback => async (...args) => {
    if (useDefaultCatalog && String(args[0]) === catalogUrl) return Response.json(defaultCatalog);
    return providerResponse(await callback(...args), args[0]);
  };
  const result = t.mock.method(globalThis, "fetch", implementation ? wrap(implementation) : undefined);
  const change = result.mock.mockImplementation.bind(result.mock);
  result.mock.mockImplementation = callback => change(wrap(callback));
  return result;
}
export const marketMock = (t, implementation) => brokerMock(t, implementation, true);
