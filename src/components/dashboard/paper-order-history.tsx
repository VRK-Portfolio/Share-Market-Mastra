"use client";

import { memo, useMemo, useState } from "react";
import { Input, SelectField, SelectItem } from "../ui/controls";
import { paperTradeHistory } from "../../lib/market/paper-history";
import { activePaperOrder } from "../../lib/market/paper-order-schemas";
import { PaperTradingError } from "../../lib/market/paper-trading";
import type { PaperAccount } from "../../lib/market/paper-trading";
import { paperSegment } from "../../lib/market/paper-instruments";
import { paperChargeLabels } from "../../lib/market/paper-costs";
import { PaperPager } from "./paper-pager";
import { money } from "./format";

const time = (at: number) => `${new Date(at).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
})} IST`;

export const PaperOrderHistory = memo(function PaperOrderHistory({ account, segment }: {
  account: PaperAccount; segment?: "CASH" | "FNO";
}) {
  const [view, setView] = useState("completed");
  const [detail, setDetail] = useState("summary");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const result = useMemo(() => {
    try { return { history: paperTradeHistory(account, segment), error: null }; }
    catch (error) {
      if (!(error instanceof PaperTradingError)) throw error;
      return { history: null, error: error.message };
    }
  }, [account, segment]);
  const history = result.history;
  if (!history) return <p role="alert" className="text-xs text-negative">{result.error}</p>;
  const matches = (item: { symbol: string; exchange: string; product: string }) =>
    `${item.symbol} ${item.exchange} ${item.product}`.includes(search.trim().toUpperCase());
  const completed = history.completed.filter(matches).toReversed();
  const fills = history.rows.filter(({ fill }) => matches(fill)).toReversed();
  const activity = account.orders.filter(order => !activePaperOrder(order) && (!segment || paperSegment(order) === segment) && matches(order)).toReversed();
  const total = view === "completed" ? completed.length : view === "fills" ? fills.length : view === "daily" ? history.daily.length : activity.length;
  const currentPage = Math.min(page, Math.max(0, total - 1));
  const trade = completed[currentPage];
  const row = fills[currentPage];
  const charges = row?.fill.charges;
  const day = history.daily[currentPage];
  const order = activity[currentPage];
  return <section className="paper-record-view text-xs" aria-label="Paper order history and success rate">
    <dl className="paper-metrics">
      <div><dt>Historical success</dt><dd>{history.successRate === null ? "--" : `${history.successRate.toFixed(1)}%`} · {history.completed.length} closed</dd></div>
      <div><dt>Closed-trade P&amp;L</dt><dd>{money(history.realized / 100)}</dd></div>
    </dl>
    <div className="paper-form-grid">
      <SelectField label="History" value={view} onChange={value => { setView(value); setPage(0); setDetail("summary"); }}>
        <SelectItem id="completed" textValue="Closed trades">Closed trades</SelectItem><SelectItem id="fills" textValue="All fills">All fills</SelectItem>
        <SelectItem id="daily" textValue="Daily P&L">Daily P&amp;L</SelectItem><SelectItem id="activity" textValue="Order activity">Order activity</SelectItem>
      </SelectField>
      <label className="field-label">Find a trade<Input aria-label="Search paper history" type="search" className="field mt-1 w-full"
        value={search} disabled={view === "daily"} onChange={event => { setSearch(event.target.value); setPage(0); }} /></label>
    </div>
    {!!total && view !== "daily" && <SelectField label="Details" value={detail} onChange={setDetail}>
      <SelectItem id="summary" textValue="Summary">Summary</SelectItem><SelectItem id="prices" textValue="Prices & values">Prices &amp; values</SelectItem>
      <SelectItem id="costs" textValue="Fees & result">Fees &amp; result</SelectItem>
      {view === "fills" && <SelectItem id="levies" textValue="Other levies">Other levies</SelectItem>}
      <SelectItem id="notes" textValue="Notes & timestamps">Notes &amp; timestamps</SelectItem>
    </SelectField>}
    {!total ? <p className="paper-empty-state text-muted">No {view === "completed" ? "closed trades" : view === "fills" ? "fills" : view === "daily" ? "daily results" : "order activity"}{search && view !== "daily" ? " match your search" : " yet"}.</p>
      : <article className="paper-record-card">
        {view === "completed" && trade && <>
          <h3 className="break-words font-semibold">{trade.symbol} · {trade.product}</h3>
          {detail === "summary" ? <dl className="paper-metrics">
            <div><dt>Net P&amp;L</dt><dd className={trade.realized >= 0 ? "text-positive" : "text-negative"}>{money(trade.realized / 100)}</dd></div>
            <div><dt>Quantity</dt><dd>{trade.quantity} · {trade.entrySide === "BUY" ? "Long" : "Short"}</dd></div>
            <div><dt>Exchange</dt><dd>{trade.exchange}</dd></div><div><dt>Closed</dt><dd>{time(trade.closedAt)}</dd></div>
          </dl> : detail === "prices" ? <dl className="paper-metrics">
            <div><dt>Average entry</dt><dd>{money(trade.entryValue / trade.quantity / 100)}</dd></div>
            <div><dt>Average exit</dt><dd>{money(trade.exitValue / trade.quantity / 100)}</dd></div>
            <div><dt>Entry value</dt><dd>{money(trade.entryValue / 100)}</dd></div><div><dt>Exit value</dt><dd>{money(trade.exitValue / 100)}</dd></div>
          </dl> : detail === "costs" ? <dl className="paper-metrics">
            <div><dt>Gross P&amp;L</dt><dd>{money((trade.realized + trade.fees) / 100)}</dd></div><div><dt>Fees</dt><dd>{money(trade.fees / 100)}</dd></div>
            <div><dt>Net P&amp;L</dt><dd>{money(trade.realized / 100)}</dd></div><div><dt>Cost model</dt><dd>{trade.costModel}</dd></div>
          </dl> : <div className="space-y-2"><p>{trade.outcomeReason}</p><p>Opened {time(trade.openedAt)}</p><p>Closed {time(trade.closedAt)}</p></div>}
        </>}
        {view === "fills" && row && <>
          <h3 className="break-words font-semibold">{row.fill.symbol} · {row.fill.side} · {row.fill.product}</h3>
          {detail === "costs" || detail === "levies" ? charges ? <dl className="paper-metrics" aria-label="Paper charges breakdown">
            {(detail === "levies" ? ["exchange", "ipft", "sebi", "stampDuty", "dp"] as const : ["brokerage", "stt", "gst"] as const)
              .map(name => <div key={name}><dt>{paperChargeLabels[name]}</dt><dd>{money(charges[name] / 100)}</dd></div>)}
            {detail === "costs" && <div><dt>Total charges</dt><dd>{money(charges.total / 100)}</dd></div>}
          </dl> : <p>Saved fees: {money((row.fill.fees ?? 0) / 100)} · {row.fill.costModel ?? "LEGACY"}</p>
            : detail === "notes" ? <p>{row.role} · {row.fill.reason ?? "MARKET"} · {time(row.fill.at)}</p>
              : <dl className="paper-metrics">
                <div><dt>Quantity</dt><dd>{row.fill.quantity}</dd></div><div><dt>Fill price</dt><dd>{money(row.fill.price / 100)}</dd></div>
                <div><dt>Entry price</dt><dd>{money(row.entryPrice / 100)}</dd></div><div><dt>Order value</dt><dd>{money(row.fill.price * row.fill.quantity / 100)}</dd></div>
                <div><dt>Realized P&amp;L</dt><dd>{money(row.fill.realized / 100)}</dd></div><div><dt>Exchange</dt><dd>{row.fill.exchange}</dd></div>
              </dl>}
        </>}
        {view === "daily" && day && <>
          <h3 className="font-semibold">{day.date} · {day.fills} fills</h3>
          <dl className="paper-metrics"><div><dt>Profit</dt><dd className="text-positive">{money(day.profit / 100)}</dd></div>
            <div><dt>Loss</dt><dd className="text-negative">{money(day.loss / 100)}</dd></div><div><dt>Net P&amp;L</dt><dd>{money(day.netRealized / 100)}</dd></div></dl>
        </>}
        {view === "activity" && order && <>
          <h3 className="break-words font-semibold">{order.symbol} · {order.kind}</h3>
          {detail === "notes" ? <p>{order.reason ?? "No additional notes."}</p> : <dl className="paper-metrics">
            <div><dt>Status</dt><dd>{order.status}</dd></div><div><dt>Instruction</dt><dd>{order.side} {order.quantity} · {order.product}</dd></div>
            <div><dt>Limit</dt><dd>{money(order.limitPrice ? order.limitPrice / 100 : null)}</dd></div>
            <div><dt>Fill</dt><dd>{money(order.fillPrice ? order.fillPrice / 100 : null)}</dd></div>
          </dl>}
        </>}
      </article>}
    <PaperPager page={currentPage} total={total} onChange={setPage} label="Paper history pages" />
    <a href="/risk" className="text-xs text-accent underline">Full performance &amp; risk report</a>
  </section>;
});
