import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fillPaperOrder, newPaperAccount, paperAccountSchema, paperPositionMark, paperRequiredMargin } from "../src/lib/market/paper-trading.ts";
import { nextPaperProcessing, placePaperOrder, processPaperOrders } from "../src/lib/market/paper-orders.ts";
import { paperTradeHistory } from "../src/lib/market/paper-history.ts";
import { assertPaperEntryRisk, paperExitSuggestion, paperRiskReport } from "../src/lib/market/paper-risk.ts";
import { paperPriceKey } from "../src/lib/market/paper-instruments.ts";
import { paperExecutionPrice } from "../src/lib/market/paper-costs.ts";

const now = Date.parse("2026-11-17T11:30:00+05:30");
const instrument = { exchange: "NSE", tradingSymbol: "TEST99NOVFUT", brokerSymbol: "NSE-TEST-23Nov99-FUT",
  underlying: "TEST", instrumentType: "FUT", expiry: "2099-11-23", strikePrice: null, lotSize: 10, tickSize: 0.05 };
const quote = (changes = {}) => ({ symbol: instrument.tradingSymbol, exchange: "NSE", product: "MIS", segment: "FNO",
  instrument, price: 100, tradeTime: now, ...changes });
const tick = q => ({ ...q, receivedAt: new Date(now).toISOString(), observedAt: now, paperQuoteProof: "kite:verify-rest" });
const fill = (account, side = "BUY", quantity = 10, changes = {}, protection = { targetPrice: 110, stopPrice: 99 }) =>
  fillPaperOrder(account, quote(changes), side, quantity, now, randomUUID(), "MARKET", { costAware: true, protection });

test("saved legacy F&O identities load without changing financial history or subsequent fills", () => {
  const account = fill(newPaperAccount());
  const legacy = JSON.parse(JSON.stringify(account).replaceAll('"brokerSymbol":', '"growwSymbol":'));
  const restored = paperAccountSchema.parse(legacy);
  assert.deepEqual(restored, account);
  assert.ok(!JSON.stringify(restored).includes('"growwSymbol":'));
  const command = randomUUID();
  assert.deepEqual(
    fillPaperOrder(restored, quote({ price: 105 }), "SELL", 10, now, command, "MARKET", { costAware: true }),
    fillPaperOrder(account, quote({ price: 105 }), "SELL", 10, now, command, "MARKET", { costAware: true }),
  );
});

test("conflicting persisted contract identities fail closed in positions, orders and fills", () => {
  const account = fill(newPaperAccount());
  for (const collection of ["positions", "orders", "fills"]) {
    const saved = structuredClone(account);
    const contract = saved[collection][0].instrument;
    contract.growwSymbol = contract.brokerSymbol;
    assert.deepEqual(paperAccountSchema.parse(saved), account);
    contract.growwSymbol = "OTHER-CONTRACT";
    assert.equal(paperAccountSchema.safeParse(saved).success, false);
  }
});

test("futures longs and shorts fund full notional in MIS/NRML and P&L multiplies contract units only once", () => {
  for (const product of ["MIS", "NRML"]) for (const side of ["BUY", "SELL"]) {
    const opened = fill(newPaperAccount(), side, 10, { product },
      side === "BUY" ? { targetPrice: 110, stopPrice: 99 } : { targetPrice: 90, stopPrice: 101 });
    const position = opened.positions[0];
    assert.equal(position.margin, position.basis);
    assert.equal(paperRequiredMargin(product, 100000, "FNO"), 100000);
    assert.equal(paperPositionMark(position, tick(quote({ price: 105 })), now).pnl,
      (side === "BUY" ? 1 : -1) * (105000 - position.basis));
    const closed = fill(opened, side === "BUY" ? "SELL" : "BUY", 10, { product, price: 105 }, undefined);
    assert.equal(closed.cash, closed.initialBalance + closed.realized);
    assert.equal(paperTradeHistory(closed).completed.length, 1);
    assert.equal(closed.positions.length, 0);
    assert.ok(paperAccountSchema.safeParse(closed).success);
  }
});

test("options reserve full premium, reject uncovered SELL, support partial lots and retain linked protection", () => {
  for (const instrumentType of ["CE", "PE"]) {
    const option = { ...instrument, instrumentType, strikePrice: 100, tradingSymbol: `TEST99NOV100${instrumentType}` };
    const changes = { symbol: option.tradingSymbol, instrument: option, product: "NRML" };
    assert.throws(() => fill(newPaperAccount(), "SELL", 10, changes), /exit-only/);
    const opened = fill(newPaperAccount(), "BUY", 20, changes);
    assert.equal(opened.positions[0].margin, 200100);
    const partial = fill(opened, "SELL", 10, { ...changes, price: 105 }, undefined);
    assert.equal(partial.positions[0].quantity, 10);
    assert.equal(partial.orders[0].quantity, 10);
    assert.equal(paperTradeHistory(partial, "FNO").completed.length, 0);
    const closed = fill(partial, "SELL", 10, { ...changes, price: 110 }, undefined);
    assert.equal(paperTradeHistory(closed, "FNO").completed[0].realized, closed.realized);
    assert.throws(() => fill(opened, "SELL", 30, changes, undefined), /Close no more/);
  }
});

test("open-option exit suggestions use premium levels and respect expiry square-off and unresolved expiry", () => {
  const option = { ...instrument, instrumentType: "PE", strikePrice: 100,
    tradingSymbol: "TEST26NOV100PE", expiry: "2026-11-17" };
  const opened = fill(newPaperAccount(), "BUY", 20,
    { symbol: option.tradingSymbol, instrument: option, product: "NRML" });
  const position = opened.positions[0];
  const optionTick = (price, at) => ({
    ...tick(quote({ symbol: option.tradingSymbol, price, tradeTime: at })),
    observedAt: at, receivedAt: new Date(at).toISOString(),
  });
  assert.match(paperExitSuggestion(position, opened.orders, optionTick(110, now), now).title, /target reached/);
  assert.match(paperExitSuggestion(position, opened.orders, optionTick(99, now), now).title, /stop-loss reached/);
  const cutoff = Date.parse("2026-11-17T15:20:00+05:30");
  assert.equal(paperExitSuggestion(position, opened.orders, optionTick(105, cutoff - 1), cutoff - 1).action, "HOLD");
  const due = paperExitSuggestion(position, opened.orders, optionTick(105, cutoff), cutoff);
  assert.equal(due.action, "EXIT");
  assert.match(due.reason, /Expiry-day square-off/);
  const expired = paperExitSuggestion(position, opened.orders, optionTick(105, now + 86_400_000), now + 86_400_000);
  assert.equal(expired.action, "REVIEW");
  assert.equal(expired.title, "Expired position needs review");
});

test("contract lots, ticks, expiry and product validation cannot be bypassed with legacy execution options", () => {
  assert.throws(() => fill(newPaperAccount(), "BUY", 1), /whole-lot/);
  assert.throws(() => fill(newPaperAccount(), "BUY", 10, {}, { targetPrice: 110.01, stopPrice: 99 }), /tick size/);
  assert.throws(() => fill(newPaperAccount(), "BUY", 10, { product: "CNC" }), /matching product/);
  assert.throws(() => fill(newPaperAccount(), "BUY", 10, { instrument: { ...instrument, expiry: "2020-01-01" } }), /expired/);
  assert.throws(() => fillPaperOrder(newPaperAccount(), quote(), "BUY", 1, now), /whole-lot/);
});

test("shared cash, history and live marks remain segment-isolated even for the same trading symbol", () => {
  const cashQuote = { ...quote(), segment: "CASH", instrument: undefined, product: "MIS" };
  let account = fillPaperOrder(newPaperAccount(), cashQuote, "BUY", 10, now);
  account = fill(account);
  assert.equal(account.positions.length, 2);
  assert.equal(paperPositionMark(account.positions[0], tick(quote()), now), null);
  assert.equal(paperPositionMark(account.positions[1], tick(cashQuote), now), null);
  assert.equal(paperRiskReport(account, { [paperPriceKey(quote())]: tick(quote()) }, now).equity, null);
  account = fill(account, "SELL", 10, { price: 105 }, undefined);
  assert.equal(account.positions.length, 1);
  assert.equal(paperTradeHistory(account, "FNO").completed.length, 1);
  assert.equal(paperTradeHistory(account, "CASH").rows.length, 1);
  assert.equal(paperTradeHistory(account, "CASH").completed.length, 0);
  assert.ok(paperAccountSchema.safeParse(account).success);
});

test("contract limits reserve full fees and notional, respect price limits and automatically attach protective exits", () => {
  const pending = placePaperOrder(newPaperAccount(), {
    symbol: instrument.tradingSymbol, exchange: "NSE", segment: "FNO", product: "NRML", side: "BUY",
    quantity: 10, kind: "LIMIT", limitPrice: 100, protection: { targetPrice: 110, stopPrice: 99 },
  }, now, randomUUID(), { costAware: true, instrument });
  assert.equal(pending.orders[0].reservedCash, 102364);
  const filled = processPaperOrders(pending, quote(), now, { costAware: true, tickSize: instrument.tickSize });
  assert.equal(filled.fills[0].price, 10000);
  assert.equal(filled.positions[0].margin, 100000);
  const closed = processPaperOrders(filled, quote({ price: 110 }), now, { costAware: true, tickSize: instrument.tickSize });
  assert.equal(closed.positions.length, 0);
  assert.equal(closed.fills[1].reason, "TARGET");
  assert.equal(closed.fills[1].segment, "FNO");
  const wrongSegment = processPaperOrders(filled, { ...quote({ price: 110 }), segment: "CASH", instrument: undefined }, now, { costAware: true });
  assert.equal(wrongSegment.positions.length, 1);
});

test("CE and PE targets and stops execute on premium prices with whole lots, slippage and one linked exit", () => {
  for (const instrumentType of ["CE", "PE"]) for (const [price, reason] of [[110, "TARGET"], [95, "STOP_LOSS"]]) {
    const option = { ...instrument, instrumentType, strikePrice: 100, tradingSymbol: `TEST99NOV100${instrumentType}` };
    const q = quote({ symbol: option.tradingSymbol, instrument: option, product: "NRML" });
    const opened = fill(newPaperAccount(), "BUY", 20, q);
    const crossed = { ...q, price };
    const instruction = nextPaperProcessing(opened, { [paperPriceKey(q)]: tick(crossed) }, now);
    assert.equal(instruction.segment, "FNO");
    const closed = processPaperOrders(opened, crossed, now, { costAware: true, tickSize: option.tickSize });
    const exit = closed.fills.at(-1);
    assert.equal(exit.reason, reason);
    assert.equal(exit.side, "SELL");
    assert.equal(exit.quantity, 20);
    assert.equal(exit.price, Math.round(paperExecutionPrice(price, "SELL", option.tickSize) * 100));
    assert.equal(closed.orders[0].fillPrice, exit.price);
    assert.equal(closed.positions.length, 0);
    const repeated = processPaperOrders(closed, { ...q, price: reason === "TARGET" ? 95 : 110 }, now, { costAware: true });
    assert.equal(repeated.fills.length, 2);
    assert.equal(repeated.cash, closed.cash);
  }
});

test("expiry-day NRML square-off uses observed contract prices and never fabricates settlement afterward", () => {
  const expiry = { ...instrument, expiry: "2026-11-17" };
  const opened = fill(newPaperAccount(), "BUY", 10, { product: "NRML", instrument: expiry });
  const cutoff = Date.parse("2026-11-17T15:20:00+05:30");
  const q = quote({ product: "NRML", instrument: expiry, tradeTime: cutoff });
  const command = nextPaperProcessing(opened, { [paperPriceKey(q)]: { ...tick(q), observedAt: cutoff, receivedAt: new Date(cutoff).toISOString() } }, cutoff);
  assert.equal(command.segment, "FNO");
  const closed = processPaperOrders(opened, q, cutoff, { costAware: true });
  assert.equal(closed.fills[1].reason, "SQUARE_OFF");
  assert.equal(closed.positions.length, 0);
  assert.throws(() => fillPaperOrder(newPaperAccount(), q, "BUY", 10, cutoff), /expiry day/);
});

test("risk concentration combines futures and option premium exposure for the same underlying", () => {
  const opened = fill(newPaperAccount(), "BUY", 100);
  const option = { ...instrument, instrumentType: "CE", strikePrice: 100, tradingSymbol: "TEST99NOV100CE" };
  const next = fill(opened, "BUY", 100, { symbol: option.tradingSymbol, instrument: option });
  const prices = { [paperPriceKey(quote())]: tick(quote()),
    [paperPriceKey(quote({ symbol: option.tradingSymbol }))]: tick(quote({ symbol: option.tradingSymbol })) };
  assert.throws(() => assertPaperEntryRisk(opened, next, { ...quote({ symbol: option.tradingSymbol, instrument: option }),
    underlying: "TEST", side: "BUY", quantity: 100, price: 100.05, stop: 99, tickSize: 0.05 }, prices, now), /20%/);
});
