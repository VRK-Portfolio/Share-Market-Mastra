import { createHmac } from "node:crypto";
import { orderPreviewSchema, orderResultSchema } from "./order-schemas.ts";
import type { OrderPreview, OrderResult } from "./order-schemas.ts";
import { paperDatabase } from "../paper/database.ts";
import { sessionKey } from "./session.ts";

type OrderRecord = { _id: string; owner: string; preview: OrderPreview; attempted: boolean; result?: OrderResult };
const collection = async () => (await paperDatabase()).collection<OrderRecord>("kite_order_reviews");
const owner = (token: string) => createHmac("sha256", sessionKey()).update(`kite-orders:v1:${token}`).digest("hex");
export async function storePreview(token: string, preview: OrderPreview) {
  const result = await (await collection()).insertOne({ _id: preview.reference, owner: owner(token), preview: orderPreviewSchema.parse(preview), attempted: false });
  if (!result.acknowledged) throw new Error("Order review persistence was not acknowledged.");
}
export async function loadPreview(token: string, reference: string) {
  const record = await (await collection()).findOne({ _id: orderPreviewSchema.shape.reference.parse(reference), owner: owner(token) }, { maxTimeMS: 8000 });
  return record ? orderPreviewSchema.parse(record.preview) : null;
}
export async function claimOrder(reference: string) {
  const result = await (await collection()).updateOne({ _id: orderPreviewSchema.shape.reference.parse(reference), attempted: false },
    { $set: { attempted: true } }, { maxTimeMS: 8000 });
  if (!result.acknowledged) throw new Error("Order attempt persistence was not acknowledged; no order may be sent.");
  return result.matchedCount === 1;
}
export async function wasAttempted(reference: string) {
  return !!await (await collection()).findOne({ _id: orderPreviewSchema.shape.reference.parse(reference), attempted: true }, { maxTimeMS: 8000 });
}
export async function storeResult(result: OrderResult) {
  const updated = await (await collection()).updateOne({ _id: result.reference, attempted: true }, { $set: { result: orderResultSchema.parse(result) } }, { maxTimeMS: 8000 });
  if (!updated.acknowledged || updated.matchedCount !== 1) throw new Error("Order outcome persistence failed; check the broker before another order.");
}
export async function loadResult(reference: string) {
  const record = await (await collection()).findOne({ _id: orderPreviewSchema.shape.reference.parse(reference) }, { maxTimeMS: 8000 });
  return record?.result ? orderResultSchema.parse(record.result) : null;
}
