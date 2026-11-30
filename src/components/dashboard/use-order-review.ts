"use client";

import { useRef, useState } from "react";
import { orderPreviewSchema, orderResultSchema } from "../../lib/groww/order-schemas";
import type { OrderPreview, OrderResult, OrderSelection } from "../../lib/groww/order-schemas";

export function useOrderReview(onSessionExpired: () => void) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [result, setResult] = useState<OrderResult | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const canReviewAgain = !!result && (result.execution === "PAPER" && result.state !== "UNKNOWN" ||
    result.state === "NOT_SUBMITTED" || !!result.brokerStatus &&
    ["REJECTED", "FAILED", "CANCELLED", "COMPLETED", "EXECUTED", "DELIVERY_AWAITED"].includes(result.brokerStatus));

  async function jsonRequest(init: RequestInit, query = "") {
    const response = await fetch(`/api/groww/orders${query}`, { ...init, signal: AbortSignal.timeout(45_000), cache: "no-store" });
    const body: unknown = await response.json();
    const retainedSession = body && typeof body === "object" && "sessionExpired" in body && body.sessionExpired === false;
    if (response.status === 401 && !retainedSession) onSessionExpired();
    return { response, body };
  }
  function message(body: unknown) {
    return body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : "Order processing failed. If you confirmed, check Groww by reference before creating another order.";
  }
  async function review(order: OrderSelection) {
    if (pending.current || preview || attempted) return;
    pending.current = true;
    setBusy(true); setError(""); setConfirmed(false);
    try {
      const { response, body } = await jsonRequest({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(order) });
      if (!response.ok) throw new Error(message(body));
      const value = orderPreviewSchema.parse(body);
      if (JSON.stringify(value.order) !== JSON.stringify(order)) throw new Error("Order review did not match your instructions. No order was sent.");
      setPreview(value);
    } catch (error) { setError(error instanceof Error ? error.message : "Unable to review this order."); }
    finally { pending.current = false; setBusy(false); }
  }
  async function submit() {
    if (pending.current || !preview || !confirmed || attempted) return;
    pending.current = true; setBusy(true); setAttempted(true); setError("");
    try {
      const { response, body } = await jsonRequest({ method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reference: preview.reference, confirmed: true }) });
      const value = orderResultSchema.safeParse(body);
      if (!value.success || value.data.reference !== preview.reference || value.data.execution !== preview.order.execution) {
        throw new Error(message(body));
      }
      setResult(value.data);
      if (!response.ok && value.data.state === "UNKNOWN") setError("The request did not confirm execution. Check status; never submit a duplicate.");
    } catch (error) {
      setResult({ reference: preview.reference, execution: preview.order.execution, state: "UNKNOWN",
        message: "Confirmation was sent, but its outcome could not be verified. Do not submit another order. Check status or check this reference in Groww." });
      setError(error instanceof Error ? error.message : "Unable to confirm order outcome.");
    } finally { pending.current = false; setBusy(false); }
  }
  async function checkStatus() {
    if (pending.current || !preview || !attempted) return;
    pending.current = true; setBusy(true); setError("");
    try {
      const { response, body } = await jsonRequest({ method: "GET" }, `?${new URLSearchParams({ reference: preview.reference })}`);
      if (!response.ok) throw new Error(message(body));
      const value = orderResultSchema.parse(body);
      if (value.reference !== preview.reference || value.execution !== preview.order.execution) throw new Error("Order status did not match your reference.");
      setResult(value);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not verify order status. Check Groww; do not resubmit."); }
    finally { pending.current = false; setBusy(false); }
  }
  function edit() {
    if (pending.current || attempted) return;
    setPreview(null); setConfirmed(false); setError("");
  }
  function reset() {
    if (pending.current || attempted && !canReviewAgain) return;
    setPreview(null); setResult(null); setAttempted(false); setConfirmed(false); setError("");
  }
  return { busy, error, setError, preview, result, confirmed, setConfirmed, attempted, canReviewAgain,
    review, submit, checkStatus, edit, reset };
}
