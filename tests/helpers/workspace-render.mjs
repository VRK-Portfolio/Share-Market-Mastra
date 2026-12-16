import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { blackScholes } from "../../src/lib/market/option-analytics.ts";

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const root = new URL("../../src/components/dashboard/", import.meta.url);
const reactUrl = import.meta.resolve("react");

export async function renderWorkspace({ type = "CE", stale = false, now = Date.parse("2026-11-17T11:00:00+05:30") } = {}) {
  const option = type === "CE" || type === "PE";
  const instrument = {
    exchange: "NSE", tradingSymbol: `NIFTY26NOV100${type}`, brokerSymbol: `NFO:NIFTY26NOV100${type}`,
    underlying: "NIFTY", instrumentType: type, expiry: "2026-11-23", strikePrice: type === "FUT" ? null : 100,
    lotSize: 25, tickSize: 0.05,
  };
  const premium = option ? blackScholes({
    type, spot: 100, strike: 100, years: (Date.parse("2026-11-23T15:30:00+05:30") - now) / (365 * 86400_000),
    volatility: 0.2, rate: 0.06, dividend: 0,
  }).price : 100;
  const price = option ? premium : 100;
  const tradeTime = stale ? now - 60_001 : now;
  const data = {
    symbol: type === "CASH" ? "INFY" : instrument.tradingSymbol, exchange: "NSE", interval: "15minute",
    segment: type === "CASH" ? "CASH" : "FNO", ...(type !== "CASH" ? { instrument } : {}),
    fetchedAt: new Date(now).toISOString(), omittedCandles: 0,
    quote: { price, change: 0.1, changePercent: 1, open: price, high: price + 0.2, low: price - 0.2,
      previousClose: price - 0.1, volume: 10000, openInterest: 20000, lastTradeTime: tradeTime },
    candles: Array.from({ length: 60 }, (_, i) => ({
      time: now / 1000 - (60 - i) * 900, open: price, close: price, high: price + 0.05, low: Math.max(0.01, price - 0.05), volume: 1000,
    })),
    technical: { ema20: price * 0.99, ema50: price * 0.98, rsi: 60, atr: price * 0.02,
      vwap: price * 0.99, macd: { value: 0.02, signal: 0.01, histogram: 0.01 },
      supertrend: { value: price * 0.98, direction: "bullish" }, overlays: { ema20: [], vwap: [], supertrend: [] } },
  };
  const snapshot = {
    contract: instrument,
    underlying: { exchange: "NSE", tradingSymbol: "NIFTY", brokerSymbol: "NSE:NIFTY", name: "Nifty", instrumentType: "IDX" },
    quote: { symbol: "NIFTY", exchange: "NSE", name: "Nifty", price: 100, previousClose: 99, lastTradeTime: tradeTime, fetchedAt: data.fetchedAt },
  };
  const selectionKey = JSON.stringify([data.symbol, "NSE", "15minute", data.segment, data.instrument?.brokerSymbol, 0]);
  const optionKey = JSON.stringify(["NSE", instrument.brokerSymbol]);
  const seed = { key: optionKey, requestKey: JSON.stringify([optionKey, data.fetchedAt, 0]), data: snapshot };
  const overrides = new Map([
    ["use-instrument-prices.ts", moduleUrl("export const useInstrumentPrices = () => ({ prices: {}, error: null, reconnect() {} });")],
    ["use-live-quote.ts", moduleUrl(`export const useLiveQuote = () => ({ tick: null, fresh: ${!stale}, connected: true, error: null, reconnect() {} });`)],
    ["stock-recommendation.tsx", moduleUrl("export const StockRecommendation = () => null;")],
    ["paper-trading.tsx", moduleUrl(`import { createElement } from "${reactUrl}"; export const PaperTrading = () => createElement("button", { className: "paper-trading-launcher" }, "Paper trade");`)],
    ["kite-portfolio.tsx", moduleUrl(`import { createElement } from "${reactUrl}"; export const KitePortfolio = () => createElement("aside", { "aria-label": "Holdings portfolio" }, "Holdings");`)],
  ]);
  const optionReact = moduleUrl(`
    export * from "${reactUrl}";
    import { useState as state } from "${reactUrl}";
    export const useState = initial => state(initial === null ? ${JSON.stringify(seed)} : typeof initial === "function" ? ${now} : initial);
  `);
  const liveReact = moduleUrl(`
    export * from "${reactUrl}";
    import { useState as state } from "${reactUrl}";
    let cursor = 0;
    const seeds = ${JSON.stringify({ 1: type === "CASH" ? null : instrument, 2: "", 8: { key: selectionKey, data } })};
    export const useState = initial => { const index = cursor++ % 12; return state(index in seeds ? seeds[index] : initial); };
  `);
  const dashboardReact = moduleUrl(`
    export * from "${reactUrl}";
    import { useState as state } from "${reactUrl}";
    let cursor = 0;
    export const useState = initial => state(cursor++ % 3 === 0 ? true : initial);
  `);
  const cache = new Map();
  async function compile(url) {
    const name = url.pathname.split("/").at(-1);
    if (overrides.has(name)) return overrides.get(name);
    if (!url.pathname.endsWith(".tsx")) return url.href;
    if (cache.has(url.href)) return cache.get(url.href);
    const source = ts.transpileModule(await readFile(url, "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const specifiers = [...new Set([...source.matchAll(/from "([^"]+)"/g)].map(match => match[1]))];
    const mapped = new Map(await Promise.all(specifiers.map(async specifier => {
      let resolved;
      if (specifier === "react") resolved = name === "option-analytics.tsx" ? optionReact
        : name === "live-stock-analysis.tsx" ? liveReact : name === "dashboard.tsx" ? dashboardReact : reactUrl;
      else if (specifier === "next/link") resolved = moduleUrl(`import { createElement } from "${reactUrl}"; export default function Link({ children, ...props }) { return createElement("a", props, children); }`);
      else if (specifier === "next/navigation") resolved = moduleUrl(`export const usePathname = () => "${type === "CASH" ? "/" : "/fno"}";`);
      else if (!specifier.startsWith(".")) resolved = import.meta.resolve(specifier);
      else {
        const target = new URL(specifier, url);
        if (/\.[cm]?[jt]sx?$/.test(target.pathname)) resolved = await compile(target);
        else {
          const tsUrl = new URL(`${specifier}.ts`, url);
          try { await readFile(tsUrl); resolved = await compile(tsUrl); }
          catch (error) { if (error.code !== "ENOENT") throw error; resolved = await compile(new URL(`${specifier}.tsx`, url)); }
        }
      }
      return [specifier, resolved];
    })));
    const result = moduleUrl(source.replace(/from "([^"]+)"/g, (_, specifier) => `from "${mapped.get(specifier)}"`));
    cache.set(url.href, result);
    return result;
  }
  const { Dashboard } = await import(await compile(new URL("dashboard.tsx", root)));
  return renderToStaticMarkup(createElement(Dashboard, {
    segment: data.segment, terminalExpiresAt: new Date(now + 3600000).toISOString(),
    initialSelection: { segment: data.segment, symbol: data.symbol, exchange: "NSE", mode: "MIS" },
  }));
}
