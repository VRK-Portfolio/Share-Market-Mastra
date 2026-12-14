import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getOrderInstrument } from "./instruments.ts";
import { BrokerHttpError, brokerErrorResponse, brokerJson } from "./client.ts";
import { brokerFnoQuoteSchema, brokerQuoteSchema } from "./market-schemas.ts";
import { holdingsResponseSchema, positionsResponseSchema } from "./portfolio-schemas.ts";
import { clearSessionCookie, sessionResponseHeaders } from "./session.ts";
import { orderPreviewSchema, onTickSize } from "./order-schemas.ts";
import type { OrderPreview, OrderResult, OrderSelection } from "./order-schemas.ts";
import { claimOrder, loadResult, storePreview, storeResult, wasAttempted } from "./order-store.ts";
import { regularMarketSession } from "../market/market-session.ts";
import { kiteOrders } from "../kite/orders.ts";
import { KiteError } from "../kite/http.ts";

export class OrderValidationError extends Error {}

async function verifyRejectedSession(token: string, resource: string, details: { code?: string; message?: string }) {
  let expired = false;
  let valid = false;
  try {
    const account = await brokerJson(new URL("https://broker.internal/profile"), token, "account verification", AbortSignal.timeout(10_000));
    z.object({ status: z.literal("SUCCESS") }).parse(account);
    valid = true;
  } catch (error) {
    expired = error instanceof BrokerHttpError && error.status === 401;
    if (!expired) console.error("Kite order authentication could not be revalidated; retaining the session.");
  }
  const reason = [details.code, details.message].filter(Boolean).join(": ").slice(0, 200);
  return Response.json({
    error: expired ? "Kite confirmed that your access token is invalid or expired. Reconnect, then check the order reference in Kite before reviewing another order."
      : valid ? `Kite denied ${resource}, but confirmed your account token is valid. ${reason ? `${reason}. ` : ""}Check your Trading API subscription, order permissions and whitelisted static public IP in Kite API Keys. Your app session has been retained; no automatic order retry was made.`
      : `Kite rejected ${resource}, and account authentication could not be verified. ${reason ? `${reason}. ` : ""}Your session has been retained. Check the order reference in Kite; do not resubmit.`,
    sessionExpired: expired, stage: resource, upstreamStatus: 401,
    ...(details.code ? { upstreamCode: details.code } : {}),
    ...(details.message ? { upstreamMessage: details.message } : {}),
  }, { status: expired ? 401 : valid ? 403 : 502,
    headers: expired ? { ...sessionResponseHeaders, "Set-Cookie": clearSessionCookie() } : sessionResponseHeaders });
}

export async function orderErrorResponse(error: unknown, token: string, message: string) {
  return error instanceof BrokerHttpError && error.status === 401
    ? verifyRejectedSession(token, error.details.resource ?? "order access", error.details)
    : brokerErrorResponse(error, message);
}

async function verifyOrder(token: string, order: OrderSelection, signal: AbortSignal) {
  const instrument = await getOrderInstrument(order.symbol, order.exchange, order.segment, signal, token);
  if (!instrument) throw new OrderValidationError("Choose a tradable equity or an active F&O contract. Indices cannot be ordered.");
  if (order.quantity % instrument.lotSize !== 0) throw new OrderValidationError(`Quantity must be a multiple of the instrument lot size (${instrument.lotSize}).`);
  if (order.limitPrice !== null && !onTickSize(order.limitPrice, instrument.tickSize)) {
    throw new OrderValidationError(`Limit price must be a multiple of tick size ${instrument.tickSize}.`);
  }
  const url = new URL("https://broker.internal/quotes");
  url.search = new URLSearchParams({ trading_symbol: order.symbol, exchange: order.exchange, segment: order.segment }).toString();
  const quote = (order.segment === "FNO" ? brokerFnoQuoteSchema : brokerQuoteSchema).parse(await brokerJson(url, token, "quote", signal));
  if (quote.price <= 0) throw new OrderValidationError("An actual positive quote is required before reviewing an order.");
  const now = Date.now();
  if (order.orderType === "MARKET" && (quote.lastTradeTime === null || now - quote.lastTradeTime > 60_000 ||
    quote.lastTradeTime > now + 5000)) {
    const time = quote.lastTradeTime === null ? "Kite did not provide a last-trade timestamp."
      : quote.lastTradeTime > now + 5000 ? "Kite's last-trade timestamp is in the future; check the feed and server clock."
        : `Last trade: ${new Date(quote.lastTradeTime).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST (${Math.ceil((now - quote.lastTradeTime) / 1000)} seconds old).`;
    const guidance = regularMarketSession(now).phase !== "open"
      ? "Outside regular equity/F&O hours (Mon-Fri 09:15-15:30 IST). Wait for a fresh trade in the next session. Check after-market order eligibility directly in Kite."
      : "Wait for a new trade or review a LIMIT order at your chosen price. An illiquid contract or delayed feed can have no recent trades.";
    throw new OrderValidationError(`MARKET orders require a trade quote no more than 60 seconds old. ${time} ${guidance} No order was submitted.`);
  }
  const exitOnly = order.side === "SELL" && (order.product === "CNC" || instrument.instrumentType === "CE" || instrument.instrumentType === "PE");
  if (exitOnly) {
    if (order.execution === "PAPER") throw new OrderValidationError("Paper delivery/option exits are unavailable because no paper holdings ledger is maintained. No uncovered option writing is supported.");
    let available: number;
    if (order.product === "CNC") {
      const holdings = holdingsResponseSchema.parse(await brokerJson(new URL("https://broker.internal/holdings"), token, "holdings", signal));
      available = Math.max(0, holdings.payload.holdings.filter((item) => item.trading_symbol === order.symbol)
        .reduce((sum, item) => sum + (item.sellable_quantity ?? item.quantity), 0));
    } else {
      const positions = positionsResponseSchema.parse(await brokerJson(new URL("https://broker.internal/positions"), token, "positions", signal));
      available = Math.max(0, positions.payload.positions.filter((item) => item.trading_symbol === order.symbol && item.exchange === order.exchange &&
        item.segment === order.segment && item.product === order.product)
        .reduce((sum, item) => sum + item.quantity, 0));
    }
    if (order.quantity > available) throw new OrderValidationError("SELL/exit quantity exceeds your verified long holdings/positions for this product. Uncovered delivery/option shorts are not supported.");
  }
  return { instrument, quote };
}

export async function prepareOrder(token: string, order: OrderSelection, signal: AbortSignal) {
  if (order.execution === "LIVE" && process.env.KITE_LIVE_ORDERS_ENABLED !== "true") {
    throw new OrderValidationError("Kite actual orders are disabled. Configure and whitelist this server's static outbound IP, then set KITE_LIVE_ORDERS_ENABLED=true. Vercel's default dynamic egress is not sufficient. Market data and paper trading remain available.");
  }
  const { instrument, quote } = await verifyOrder(token, order, signal);
  const preview = orderPreviewSchema.parse({
    reference: randomBytes(10).toString("hex"), order, instrument,
    quotePrice: quote.price, quoteTime: quote.lastTradeTime,
    estimatedValue: (order.limitPrice ?? quote.price) * order.quantity,
    preparedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 120_000).toISOString(),
  });
  await storePreview(token, preview);
  return preview;
}

function unknownResult(preview: OrderPreview): OrderResult {
  return { reference: preview.reference, execution: preview.order.execution, state: "UNKNOWN",
    message: "Submission outcome is unknown or still processing. Do not create another order. Check status using this reference or check Kite before taking any further action." };
}
async function saveResult(result: OrderResult) {
  try { await storeResult(result); }
  catch {
    console.error("Order outcome could not be saved.", { reference: result.reference });
    // Keep the permanent attempt claim so a lost response cannot submit twice.
    throw new Error("Order outcome persistence failed. Check Kite by reference; never resubmit.");
  }
}

export async function submitOrder(token: string, preview: OrderPreview): Promise<Response> {
  const existing = await loadResult(preview.reference);
  if (existing) return Response.json(existing, { headers: sessionResponseHeaders });
  if (!await claimOrder(preview.reference)) return Response.json(unknownResult(preview), { status: 409, headers: sessionResponseHeaders });
  let dispatched = false;
  try {
    if (Date.parse(preview.expiresAt) <= Date.now()) throw new OrderValidationError("The order review expired. Review current prices and confirm a new order.");
    const { instrument, quote } = await verifyOrder(token, preview.order, AbortSignal.timeout(15_000));
    if (JSON.stringify(instrument) !== JSON.stringify(preview.instrument)) throw new OrderValidationError("Instrument lot/tick/expiry metadata changed. Review a new order.");
    const order = preview.order;
    if (order.execution === "LIVE" && process.env.KITE_LIVE_ORDERS_ENABLED !== "true") {
      throw new OrderValidationError("Kite actual orders are disabled. Verify the registered static outbound IP before enabling KITE_LIVE_ORDERS_ENABLED.");
    }
    if (order.execution === "PAPER") {
      const result: OrderResult = {
        reference: preview.reference, execution: "PAPER", state: order.orderType === "MARKET" ? "PAPER_FILLED" : "PAPER_PENDING",
        ...(order.orderType === "MARKET" ? { simulatedPrice: quote.price } : {}),
        message: order.orderType === "MARKET" ? "Paper fill simulated at the latest REST quote, without fees, slippage or liquidity modelling. No real order was sent."
          : "Paper LIMIT order recorded only, not filled. There is no background fill engine or paper holdings ledger. No real order was sent.",
      };
      await saveResult(result);
      return Response.json(result, { headers: sessionResponseHeaders });
    }
    dispatched = true;
    const result = await kiteOrders.place(token, preview);
    await saveResult(result);
    return Response.json(result, { headers: sessionResponseHeaders });
  } catch (error) {
    console.error("Order processing failed.", { reference: preview.reference, dispatched });
    const denied = dispatched && error instanceof KiteError && [401, 403].includes(error.status);
    const result = dispatched && !denied ? unknownResult(preview) : {
      reference: preview.reference, execution: preview.order.execution, state: "NOT_SUBMITTED" as const,
      message: error instanceof OrderValidationError ? error.message : denied ? `Kite rejected order authorization. ${error.message} Check account permissions and registered static outbound IP. No automatic retry was made.`
        : "Order validation failed. No order was sent. Refresh and check your session, quote and portfolio permissions.",
    };
    const failure = denied && error instanceof KiteError && error.status === 401
      ? await verifyRejectedSession(token, "order submission", { message: error.message })
      : dispatched ? null : await orderErrorResponse(error, token, result.message);
    if (dispatched && error instanceof KiteError && !denied) result.message =
      `Kite order outcome is unconfirmed. ${error.message} Check Kite by reference/tag; never resubmit automatically.`;
    if (failure) {
      const body: unknown = await failure.clone().json();
      if (body && typeof body === "object" && "error" in body && typeof body.error === "string" && !(error instanceof OrderValidationError)) {
        result.message = body.error;
      }
    }
    await saveResult(result);
    return Response.json(result, { status: error instanceof OrderValidationError ? 400 : failure?.status ?? (denied ? 403 : 502),
      headers: failure?.headers ?? sessionResponseHeaders });
  }
}

export async function orderStatus(token: string, preview: OrderPreview, signal: AbortSignal) {
  if (!await wasAttempted(preview.reference)) return { reference: preview.reference, execution: preview.order.execution,
    state: "NOT_SUBMITTED" as const, message: "This order was reviewed but has not been submitted." };
  if (preview.order.execution === "PAPER") return await loadResult(preview.reference) ?? unknownResult(preview);
  const saved = await loadResult(preview.reference);
  const result = await kiteOrders.status(token, preview, saved?.brokerOrderId, signal) ?? {
    ...unknownResult(preview), message: "No matching Kite order was found in the current order book. This is not proof of non-submission. Check the broker by tag/reference; do not resubmit.",
  };
  await saveResult(result);
  return result;
}

export const confirmOrderSchema = z.object({ reference: orderPreviewSchema.shape.reference, confirmed: z.literal(true) }).strict();
