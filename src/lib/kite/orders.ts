import { z } from "zod";
import type { OrderPreview, OrderResult } from "../broker/order-schemas.ts";
import { kiteJson } from "./http.ts";

const brokerSchema = z.object({
  order_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), status: z.string(),
  tag: z.string().nullable().optional(), status_message: z.string().nullable().optional(),
  tradingsymbol: z.string(), exchange: z.string(), transaction_type: z.string(), quantity: z.number().int(), product: z.string(),
});
const statuses: Record<string, NonNullable<OrderResult["brokerStatus"]>> = {
  COMPLETE: "EXECUTED", CANCELLED: "CANCELLED", REJECTED: "REJECTED", OPEN: "ACKED",
  "TRIGGER PENDING": "TRIGGER_PENDING", "VALIDATION PENDING": "NEW", "OPEN PENDING": "NEW",
  "MODIFY VALIDATION PENDING": "MODIFICATION_REQUESTED", "MODIFY PENDING": "MODIFICATION_REQUESTED",
  "CANCEL PENDING": "CANCELLATION_REQUESTED", "AMO REQ RECEIVED": "ACKED", "PUT ORDER REQ RECEIVED": "ACKED",
};
export const kiteOrders = {
  async place(token: string, preview: OrderPreview) {
    const order = preview.order;
    const form = new URLSearchParams({
      tradingsymbol: order.symbol, exchange: order.segment === "FNO" ? order.exchange === "NSE" ? "NFO" : "BFO" : order.exchange,
      transaction_type: order.side, order_type: order.orderType, quantity: String(order.quantity),
      product: order.product, validity: "DAY", tag: preview.reference,
      ...(order.limitPrice !== null ? { price: String(order.limitPrice) } : {}),
      ...(order.orderType === "MARKET" ? { market_protection: "-1" } : {}),
    });
    const data = z.object({ order_id: brokerSchema.shape.order_id }).parse(await kiteJson("/orders/regular", token, AbortSignal.timeout(15_000), form));
    return { reference: preview.reference, execution: "LIVE" as const, state: "BROKER_REPORTED" as const,
      brokerOrderId: data.order_id, brokerStatus: "ACKED" as const,
      message: "Kite accepted the order request, not necessarily execution. Check fills and manage exits in Kite; no linked target, stop-loss or GTT was sent." };
  },
  async status(token: string, preview: OrderPreview, brokerOrderId: string | undefined, signal: AbortSignal): Promise<OrderResult | null> {
    const data = z.array(brokerSchema).parse(await kiteJson(brokerOrderId ? `/orders/${encodeURIComponent(brokerOrderId)}` : "/orders", token, signal));
    const matches = data.filter(row => row.tag === preview.reference);
    if (!matches.length) return null;
    const ids = new Set(matches.map(row => row.order_id));
    if (ids.size !== 1) throw new Error("Multiple Kite orders matched one review tag. Reconcile directly in Kite.");
    const row = matches[matches.length - 1];
    const expectedExchange = preview.order.segment === "FNO" ? preview.order.exchange === "NSE" ? "NFO" : "BFO" : preview.order.exchange;
    if (row.tradingsymbol !== preview.order.symbol || row.exchange !== expectedExchange ||
      row.transaction_type !== preview.order.side || row.quantity !== preview.order.quantity || row.product !== preview.order.product ||
      brokerOrderId && row.order_id !== brokerOrderId) throw new Error("Kite order did not match the reviewed instruction.");
    const status = statuses[row.status];
    if (!status) throw new Error("Kite returned an unrecognized order state; reconcile in Kite before another order.");
    return { reference: preview.reference, execution: "LIVE", state: "BROKER_REPORTED", brokerOrderId: row.order_id, brokerStatus: status,
      message: `Kite reported ${row.status}. Check fills and rejection details in Kite. No linked protective exit was submitted.` };
  },
};
