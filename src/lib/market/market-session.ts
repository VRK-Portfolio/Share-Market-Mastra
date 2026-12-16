export function regularMarketSession(now: number) {
  const ist = new Date(now + 330 * 60_000);
  const date = ist.toISOString().slice(0, 10);
  const opensAt = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 9, 15) - 330 * 60_000;
  const closesAt = opensAt + (6 * 60 + 15) * 60_000;
  const phase = ist.getUTCDay() === 0 || ist.getUTCDay() === 6 ? "weekend"
    : now < opensAt ? "before-open" : now >= closesAt ? "after-close" : "open";
  return { date, phase, opensAt, closesAt };
}

export const intradayEntryCutoff = (now: number) => regularMarketSession(now).closesAt - 10 * 60_000;

export function fnoIntradayTiming(now: number) {
  const session = regularMarketSession(now);
  const minutes = (now - session.opensAt) / 60_000;
  if (session.phase !== "open") return {
    title: "Outside regular trading",
    reason: "Wait for an exchange trading session and a fresh quote. Holidays and special sessions are not verified.",
  };
  if (minutes < 15) return {
    title: "Observe the opening range",
    reason: "09:15-09:30 IST: avoid rushing into opening volatility; let the first 15-minute candle close.",
  };
  if (minutes < 135) return {
    title: "Review confirmed setups",
    reason: "09:30-11:30 IST: planning window only. Require a closed-candle breakout/retest, trend agreement, liquidity and a risk plan; the clock alone is not an entry signal.",
  };
  if (minutes < 315) return {
    title: "Be selective; do not chase",
    reason: "11:30-14:30 IST: only consider a fresh confirmed setup. Skip sideways price action and do not trade to recover a loss.",
  };
  if (minutes < 360) return {
    title: "Avoid fresh intraday entries",
    reason: "After 14:30 IST: prioritize managing existing positions and plan to close by 15:15, or earlier if your broker requires.",
  };
  return {
    title: "Planned intraday exit time reached",
    reason: "At or after 15:15 IST: review closing intraday positions now. Paper MIS square-off starts at 15:20 only with fresh prices and connected automation.",
  };
}
