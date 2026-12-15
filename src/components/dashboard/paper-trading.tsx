"use client";

import { Button, Checkbox, SelectField, SelectItem } from "../ui/controls";
import { Popover, Tabs } from "@heroui/react";
import { useEffect, useId, useRef, useState } from "react";
import { freshPaperPrice, paperPositionMark, paperQuoteError, positionKey } from "../../lib/market/paper-trading";
import type { PaperQuote } from "../../lib/market/paper-trading";
import { activePaperOrder } from "../../lib/market/paper-order-schemas";
import { nextPaperProcessing, paperProcessingAttemptKey } from "../../lib/market/paper-orders";
import { paperExitSuggestion, paperRiskReport } from "../../lib/market/paper-risk";
import { usePaperTrading } from "./use-paper-trading";
import { usePaperPrices } from "./use-paper-prices";
import { PaperOrderForm } from "./paper-order-form";
import type { PaperSelection } from "./paper-order-form";
import { PaperOrderHistory } from "./paper-order-history";
import { PaperPager } from "./paper-pager";
import { money } from "./format";
import { Icon } from "./icons";
import { paperPriceKey, paperSegment } from "../../lib/market/paper-instruments";
import { regularMarketSession } from "../../lib/market/market-session";
import { paperCharges } from "../../lib/market/paper-costs";

const sections = [
  ["trade", "Trade"], ["positions", "Positions"], ["orders", "Orders"], ["history", "History"], ["account", "Account"],
] as const;
type PaperView = typeof sections[number][0];

export function PaperTrading({ connected, onSessionExpired, segment = "CASH", workspaceSelection = null }: {
  connected: boolean; onSessionExpired: () => void; segment?: "CASH" | "FNO"; workspaceSelection?: PaperSelection | null;
}) {
  const popupId = useId();
  const titleId = useId();
  const launcher = useRef<HTMLButtonElement>(null);
  const minimize = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PaperView>("trade");
  const [accountView, setAccountView] = useState("balance");
  const [positionView, setPositionView] = useState("summary");
  const [positionPage, setPositionPage] = useState(0);
  const [orderPage, setOrderPage] = useState(0);
  const paper = usePaperTrading(connected, onSessionExpired);
  const [selection, setSelection] = useState<PaperSelection>(workspaceSelection ?? {
    symbol: "", exchange: "NSE", product: "MIS", ...(segment === "FNO" ? { segment: "FNO" } : {}),
  });
  const [workspaceSource, setWorkspaceSource] = useState(workspaceSelection);
  if (workspaceSource !== workspaceSelection) {
    setWorkspaceSource(workspaceSelection);
    if (segment === "FNO") setSelection(workspaceSelection ?? { symbol: "", exchange: "NSE", product: "MIS", segment: "FNO" });
  }
  const account = paper.account;
  const activeOrders = account?.orders.filter(activePaperOrder) ?? [];
  const positions = account?.positions.filter(position => paperSegment(position) === segment) ?? [];
  const orders = activeOrders.filter(order => paperSegment(order) === segment);
  const live = usePaperPrices([...(account?.positions ?? []), ...activeOrders, ...(selection.symbol ? [selection] : [])], connected, onSessionExpired);
  const [formError, setFormError] = useState("");
  const [now, setNow] = useState<number | null>(null);
  const [automation, setAutomation] = useState(true);
  const [automationOwner, setAutomationOwner] = useState(false);
  const automationLock = useRef(false);
  const [paused, setPaused] = useState(false);
  const lastAttempt = useRef("");
  useEffect(() => {
    if (!connected || !navigator.locks) return;
    const controller = new AbortController();
    let active = true;
    let release: (() => void) | undefined;
    void navigator.locks.request("trade-terminal-paper-automation", { signal: controller.signal }, async () => {
      if (!active) return;
      automationLock.current = true;
      setAutomationOwner(true);
      await new Promise<void>(resolve => { release = resolve; });
    }).catch(() => { /* An aborted queued lock is expected when leaving this page. */ });
    return () => {
      active = false; automationLock.current = false; setAutomationOwner(false);
      controller.abort(); release?.();
    };
  }, [connected]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const selectedTick = live.prices[paperPriceKey(selection)];
  const quote: PaperQuote | null = now !== null && freshPaperPrice(selectedTick, now)
    ? { ...selection, segment, price: selectedTick.price, tradeTime: selectedTick.tradeTime, quoteProof: selectedTick.paperQuoteProof } : null;
  const unavailable = now === null ? "Checking market session..." : paperQuoteError(quote, now);
  const marks = positions.map(position => now === null ? null : paperPositionMark(position, live.prices[paperPriceKey(position)], now));
  const markedCount = marks.filter(mark => mark !== null).length;
  const totalPnl = markedCount === positions.length ? marks.reduce((sum, mark) => sum + (mark?.pnl ?? 0), 0) : null;
  const risk = account && now !== null ? paperRiskReport(account, live.prices, now) : null;
  const needsAttention = !!(paper.error || live.error || paused || risk?.unprotected || risk?.dailyLocked);
  const launcherStatus = !connected ? "Offline" : needsAttention ? "Review" : !automation || !automationOwner ? "Paused"
    : activeOrders.length ? `${activeOrders.length} active` : "Virtual";
  function minimizePopup() {
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus());
  }
  function togglePopup() {
    if (open) { minimizePopup(); return; }
    if (segment === "FNO" && workspaceSelection) setSelection(workspaceSelection);
    setOpen(true);
    requestAnimationFrame(() => minimize.current?.focus());
  }
  const submit = paper.submit;
  useEffect(() => {
    if (!connected || !automation || !automationOwner || !automationLock.current || paused || !account || !paper.canTrade || paper.busy || now === null) return;
    const instruction = nextPaperProcessing(account, live.prices, now);
    if (!instruction) return;
    const attempt = paperProcessingAttemptKey(account, instruction, live.prices);
    if (lastAttempt.current === attempt) return;
    const timer = setTimeout(() => {
      lastAttempt.current = attempt;
      void submit(instruction).then(success => { if (!success) setPaused(true); });
    }, 0);
    return () => clearTimeout(timer);
  }, [connected, automation, automationOwner, paused, account, paper.canTrade, paper.busy, now, live.prices, submit]);
  function trade(side: "BUY" | "SELL", units: number, quote: PaperQuote | null) {
    if (!quote || paper.busy || !paper.canTrade || !account) return;
    setFormError("");
    const priceError = paperQuoteError(quote);
    if (priceError || quote.tradeTime === null) { setFormError(priceError ?? "Wait for a live price."); return; }
    if (!Number.isSafeInteger(units) || units < 1) { setFormError("Enter a positive whole-share quantity."); return; }
    let fees: number;
    try {
      fees = paperCharges(Math.round(quote.price * 100) * units, quote, side).total;
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Unable to estimate exit charges."); return;
    }
    if (!window.confirm(`PAPER ONLY: ${side} ${units} ${quote.symbol} (${quote.exchange}, ${quote.product})?\nFill price ${money(quote.price)}, captured when clicked, without slippage. Remaining protection is retained/resized where valid. Estimated charges ${money(fees / 100)} include flat Rs20 brokerage plus taxes/levies. No real order.`)) return;
    void submit({ type: "TRADE", symbol: quote.symbol, exchange: quote.exchange, product: quote.product,
      ...(quote.segment === "FNO" ? { segment: "FNO" } : {}), side, quantity: units,
      clickedQuote: { price: quote.price, tradeTime: quote.tradeTime },
      ...(quote.quoteProof ? { quoteProof: quote.quoteProof } : {}) });
  }
  const currentPositionPage = Math.min(positionPage, Math.max(0, positions.length - 1));
  const position = positions[currentPositionPage];
  const mark = marks[currentPositionPage];
  const tick = position ? live.prices[paperPriceKey(position)] : undefined;
  const closeQuote: PaperQuote | null = position && mark && tick ? { ...position, segment, price: tick.price, tradeTime: tick.tradeTime, quoteProof: tick.paperQuoteProof } : null;
  const closeError = closeQuote && now !== null ? paperQuoteError(closeQuote, now) : "Waiting for a fresh live price.";
  const suggestion = position && now !== null ? paperExitSuggestion(position, activeOrders, connected ? tick : undefined, now) : null;
  const currentOrderPage = Math.min(orderPage, Math.max(0, orders.length - 1));
  const order = orders[currentOrderPage];
  return <>
    <Button ref={launcher} type="button" className="paper-trading-launcher"
      aria-label={open ? "Minimize paper trading" : "Open paper trading"} aria-haspopup="dialog"
      aria-controls={popupId} aria-expanded={open} onClick={togglePopup}>
      <Icon name="chart" className="size-5" /><span>Paper trade</span>
      <span className="hidden rounded-full bg-white/15 px-2 py-1 text-[10px] sm:inline">{launcherStatus}</span>
      {needsAttention && <span className="sr-only">Needs attention</span>}
    </Button>
    <div hidden={!open} onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); minimizePopup(); }
    }}>
      <Popover.Dialog id={popupId} aria-labelledby={titleId} className="paper-trading-popup">
        <header className="paper-popup-header">
          <h2 id={titleId} className="flex min-w-0 items-center gap-2 text-sm font-semibold">Paper trading <span className="paper-market-tag">{segment === "FNO" ? "F&O" : "Stocks"}</span></h2>
          <Button ref={minimize} type="button" className="icon-button size-8" aria-label="Minimize paper trading" onClick={minimizePopup}><Icon name="close" className="size-4" /></Button>
        </header>
        <dl aria-label="Paper account summary" className="paper-account-summary">
          <div><dt>Cash available</dt><dd>{account ? money(account.cash / 100) : "--"}</dd></div>
          <div><dt>Open P&amp;L</dt><dd className={totalPnl !== null && totalPnl < 0 ? "text-negative" : "text-positive"}>
            {account && totalPnl !== null ? money(totalPnl / 100) : "--"}</dd></div>
        </dl>
        <Tabs selectedKey={view} onSelectionChange={key => {
          const section = sections.find(([id]) => id === key);
          if (section) setView(section[0]);
        }} className="min-h-0 min-w-0 w-full flex-1 gap-0">
          <Tabs.List aria-label="Paper trading sections" className="paper-navigation">
            {sections.map(([id, label]) => <Tabs.Tab key={id} id={id} className="paper-navigation-tab">{label}</Tabs.Tab>)}
          </Tabs.List>
          <section aria-label="Paper trading" className="paper-content">
            {(formError || live.error || view !== "trade" && (paper.error || paper.message)) && <p role={formError || live.error || paper.error ? "alert" : "status"} className="mb-2 text-xs text-warning">
              {formError || live.error || paper.error || paper.message}
            </p>}
            <Tabs.Panel id="trade" shouldForceMount className="paper-view">
              <PaperOrderForm key={segment === "FNO" ? workspaceSelection ? positionKey(workspaceSelection) : "FNO" : "CASH"}
                selection={selection} onSelection={setSelection} quote={quote} unavailable={unavailable}
                account={account} busy={paper.busy} submitError={paper.error} submitMessage={paper.message}
                disabledReason={!connected ? "Connect Kite to paper trade." : paper.busy ? "Updating paper account."
                  : !paper.canTrade || !account ? paper.error || "Waiting for paper account sync." : null}
                disabled={!connected || paper.busy || !paper.canTrade || !account} submit={submit} onSessionExpired={onSessionExpired} />
            </Tabs.Panel>
            <Tabs.Panel id="positions" shouldForceMount className="paper-view">
              {!position ? <p className="paper-empty-state text-xs text-muted">{connected ? "No open positions." : "Connect Kite to view paper positions."}</p> : <div className="paper-record-view text-xs">
                <SelectField label="Position details" value={positionView} onChange={setPositionView}>
                  <SelectItem id="summary" textValue="Summary">Summary</SelectItem><SelectItem id="protection" textValue="Exit protection">Exit protection</SelectItem><SelectItem id="margin" textValue="Value & margin">Value &amp; margin</SelectItem>
                </SelectField>
                <article className="paper-record-card" aria-label={`${position.symbol} ${position.product} position`}>
                  <h3 className="break-words font-semibold">{position.symbol} · {position.product}</h3>
                  <p>{position.quantity > 0 ? "Long" : "Short"} · {Math.abs(position.quantity)} {segment === "FNO" ? "units" : "shares"} · {position.exchange}</p>
                  {positionView === "summary" ? <dl className="paper-metrics">
                    <div><dt>Open P&amp;L</dt><dd className={mark && mark.pnl < 0 ? "text-negative" : "text-positive"}>{mark ? money(mark.pnl / 100) : "--"}</dd></div>
                    <div><dt>Live price</dt><dd>{mark ? money(mark.price) : "--"}</dd></div>
                    <div><dt>Average entry</dt><dd>{money(position.basis / Math.abs(position.quantity) / 100)}</dd></div>
                    {position.instrument && <div><dt>Expiry</dt><dd>{position.instrument.expiry} · Lot {position.instrument.lotSize}</dd></div>}
                  </dl> : positionView === "protection" ? <>
                    <p className="font-semibold">{suggestion?.title ?? "Checking exit plan..."}</p>
                    <p>{suggestion?.reason ?? "Waiting for live price."}</p>
                    <dl className="paper-metrics"><div><dt>Saved target</dt><dd>{money(suggestion?.targetPrice !== undefined ? suggestion.targetPrice / 100 : null)}</dd></div>
                      <div><dt>Saved stop</dt><dd>{money(suggestion?.stopPrice !== undefined ? suggestion.stopPrice / 100 : null)}</dd></div></dl>
                  </> : <dl className="paper-metrics">
                    <div><dt>Entry value</dt><dd>{money(position.basis / 100)}</dd></div>
                    <div><dt>Current notional</dt><dd>{mark ? money(mark.value / 100) : "--"}</dd></div>
                    <div><dt>Collateral</dt><dd>{money(position.margin / 100)}</dd></div>
                  </dl>}
                  {position.instrument && now !== null && position.instrument.expiry < regularMarketSession(now).date && <p role="alert" className="text-warning">Expired, unresolved position. No settlement price is fabricated.</p>}
                </article>
                <Button type="button" className="secondary-button w-full justify-center text-xs" disabled={paper.busy || !paper.canTrade || !closeQuote || !!closeError}
                  onPress={() => trade(position.quantity > 0 ? "SELL" : "BUY", Math.abs(position.quantity), closeQuote)}>Close paper position</Button>
                {closeError && <p className="text-warning">{closeError}</p>}
                <PaperPager page={currentPositionPage} total={positions.length} onChange={setPositionPage} label="Paper position pages" />
              </div>}
            </Tabs.Panel>
            <Tabs.Panel id="orders" shouldForceMount className="paper-view">
              <div className="paper-record-view text-xs">
                {(!automation || !automationOwner || paused || !connected) && <p role="status" className="text-warning">Automatic execution is {!connected ? "offline" : "inactive in this tab"}.</p>}
                {!order ? <p className="paper-empty-state text-muted">No pending orders.</p> : <>
                  <article className="paper-record-card" aria-label={`${order.symbol} ${order.kind} order`}>
                    <h3 className="break-words font-semibold">{order.symbol} · {order.kind}</h3>
                    <p>{order.side} {order.quantity} · {order.product} · {order.status}</p>
                    <dl className="paper-metrics">
                      {!!order.limitPrice && <div><dt>Limit</dt><dd>{money(order.limitPrice / 100)}</dd></div>}
                      {!!order.triggerPrice && <div><dt>Trigger {order.triggerDirection === "UP" ? "at/above" : "at/below"}</dt><dd>{money(order.triggerPrice / 100)}</dd></div>}
                      {!!order.targetPrice && <div><dt>Target / stop</dt><dd>{money(order.targetPrice / 100)} / {money((order.stopPrice ?? 0) / 100)}</dd></div>}
                      <div><dt>Reserved cash</dt><dd>{money(order.reservedCash / 100)}</dd></div>
                    </dl>
                    <p>{order.expiresAt ? `Expires ${new Date(order.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST` : "Saved until filled or cancelled"}</p>
                    {order.reason && <p>{order.reason}</p>}
                  </article>
                  <Button type="button" className="secondary-button w-full justify-center text-xs" disabled={paper.busy || !paper.canTrade}
                    onPress={() => { void submit({ type: "CANCEL", orderId: order.id }); }}>Cancel order</Button>
                  <PaperPager page={currentOrderPage} total={orders.length} onChange={setOrderPage} label="Paper order pages" />
                </>}
              </div>
            </Tabs.Panel>
            <Tabs.Panel id="history" shouldForceMount className="paper-view">
              {account ? <PaperOrderHistory account={account} segment={segment} /> : <p className="paper-empty-state text-xs text-muted">{connected ? "Loading paper history." : "Connect Kite to view paper history."}</p>}
            </Tabs.Panel>
            <Tabs.Panel id="account" shouldForceMount className="paper-view">
              <div className="paper-record-view text-xs">
                <SelectField label="Account" value={accountView} onChange={setAccountView}>
                  <SelectItem id="balance" textValue="Balance">Balance</SelectItem><SelectItem id="automation" textValue="Automation">Automation</SelectItem>
                  <SelectItem id="connection" textValue="Connection">Connection</SelectItem><SelectItem id="rules" textValue="Simulation rules">Simulation rules</SelectItem><SelectItem id="reset" textValue="Reset account">Reset account</SelectItem>
                </SelectField>
                <div className="paper-record-card">
                  {accountView === "balance" ? <dl className="paper-metrics">
                    <div><dt>Starting balance</dt><dd>{account ? money(account.initialBalance / 100) : "--"}</dd></div>
                    <div><dt>Available cash</dt><dd>{account ? money(account.cash / 100) : "--"}</dd></div>
                    <div><dt>Position collateral</dt><dd>{account ? money(account.positions.reduce((sum, p) => sum + p.margin, 0) / 100) : "--"}</dd></div>
                    <div><dt>Pending reservations</dt><dd>{account ? money(activeOrders.reduce((sum, o) => sum + o.reservedCash, 0) / 100) : "--"}</dd></div>
                    <div><dt>Realized P&amp;L</dt><dd>{account ? money(account.realized / 100) : "--"}</dd></div>
                  </dl> : accountView === "automation" ? <>
                    <Checkbox isSelected={automation} onChange={setAutomation} className="flex flex-row">Automatic paper execution</Checkbox>
                    <p>Pending entries, target/stop exits and square-off need fresh prices and an open, connected terminal. Minimizing keeps them running.</p>
                    {!automationOwner && connected && <p className="text-warning">Automation is inactive in this tab. Another workspace may own it, or browser coordination is unavailable.</p>}
                    {(!automation || paused) && <p className="text-warning">Automatic execution is paused.{paused && " A request failed; check account and orders before resuming."}</p>}
                    {paused && <Button type="button" className="secondary-button text-xs" disabled={paper.busy} onPress={() => {
                      lastAttempt.current = ""; setPaused(false); void paper.refresh();
                    }}>Resume automation</Button>}
                  </> : accountView === "connection" ? <>
                    <p>{!connected ? "Connect Kite to access your private paper account." : paper.syncedAt ? `Last saved sync: ${new Date(paper.syncedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST` : "Loading paper account..."}</p>
                    {connected && <div className="grid gap-2"><Button type="button" className="secondary-button text-xs" disabled={paper.busy} onPress={() => { void paper.refresh(); }}>Refresh account</Button>
                      <Button type="button" className="secondary-button text-xs" onPress={live.reconnect}>Reconnect prices</Button></div>}
                  </> : accountView === "rules" ? <>
                    <p>CASH MIS uses 5x leverage; CNC uses full cash. Futures use full notional and bought options use full premium. SELL options closes owned units only.</p>
                    <p>Whole lots/ticks, estimated flat Rs20 brokerage plus taxes/levies, and 0.05% adverse slippage apply. MIS/expiry square-off starts at 15:20 IST with fresh prices.</p>
                    <p>No offline execution, liquidity, margin-call or expiry-settlement simulation. Trigger prices are not guaranteed fills.</p>
                  </> : <>
                    <h3 className="font-semibold">Reset paper account</h3><p>Permanently clears all paper positions, orders and history on every device.</p>
                    <Button type="button" className="secondary-button text-xs text-negative" disabled={paper.busy || !paper.canTrade} onPress={() => {
                      if (window.confirm("Reset your MongoDB paper account to INR 1,00,000 on all devices? All paper positions, pending orders and trade history will be deleted.")) void submit({ type: "RESET", confirmed: true });
                    }}>Reset paper account</Button>
                  </>}
                </div>
                {risk && (risk.unprotected > 0 || risk.dailyLocked) && <p className="text-warning">{risk.unprotected} unprotected positions.{risk.dailyLocked && " Daily loss guideline reached (advisory)."}</p>}
                <a href="/risk" className="text-accent underline">Full risk &amp; performance report</a>
              </div>
            </Tabs.Panel>
          </section>
        </Tabs>
      </Popover.Dialog>
    </div>
  </>;
}
