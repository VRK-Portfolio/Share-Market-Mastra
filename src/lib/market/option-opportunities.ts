import { blackScholes, calculateOptionAnalytics } from "./option-analytics.ts";
import type { OptionAnalyticsInput } from "./option-analytics.ts";

// Risk-neutral CRR paths with fixed-IV option repricing and absorbing exit barriers.
export function calculateOptionOpportunity(input: OptionAnalyticsInput, targetPercent: number, stopPercent: number) {
  if (!Number.isFinite(targetPercent) || targetPercent < 1 || targetPercent > 500 ||
    !Number.isFinite(stopPercent) || stopPercent < 1 || stopPercent > 99) {
    throw new Error("Target must be 1%-500% and stop-loss 1%-99% of entry premium.");
  }
  const analytics = calculateOptionAnalytics(input);
  if (input.instrument.instrumentType === "FUT" || input.instrument.strikePrice === null) {
    throw new Error("Only verified CE/PE options can be ranked.");
  }
  const target = input.entryPremium * (1 + targetPercent / 100);
  const stopLoss = input.entryPremium * (1 - stopPercent / 100);
  const steps = 128;
  const dt = analytics.years / steps;
  const width = analytics.ivPercent / 100 * Math.sqrt(dt);
  const up = Math.exp(width), down = 1 / up;
  const p = (Math.exp((input.ratePercent - input.dividendPercent) / 100 * dt) - down) / (up - down);
  if (!Number.isFinite(p) || p <= 0 || p >= 1) {
    throw new Error("The probability lattice is unstable for these rate, IV and expiry assumptions.");
  }
  let live = [1], profitProbability = 0, targetProbability = 0;
  for (let step = 1; step <= steps; step++) {
    const next = new Array<number>(step + 1).fill(0);
    for (let node = 0; node < live.length; node++) {
      next[node] += live[node] * (1 - p);
      next[node + 1] += live[node] * p;
    }
    for (let node = 0; node <= step; node++) {
      if (!next[node]) continue;
      const spot = input.spot * Math.exp((2 * node - step) * width);
      const premium = step === steps
        ? Math.max(0, (input.instrument.instrumentType === "CE" ? 1 : -1) * (spot - input.instrument.strikePrice))
        : blackScholes({
          type: input.instrument.instrumentType, spot, strike: input.instrument.strikePrice,
          years: (steps - step) * dt, volatility: analytics.ivPercent / 100,
          rate: input.ratePercent / 100, dividend: input.dividendPercent / 100,
        }).price;
      if (premium >= target) {
        targetProbability += next[node];
        profitProbability += next[node];
        next[node] = 0;
      } else if (premium <= stopLoss) {
        next[node] = 0;
      } else if (step === steps && premium > input.entryPremium) {
        profitProbability += next[node];
      }
    }
    live = next;
  }
  return {
    target, stopLoss, ivPercent: analytics.ivPercent,
    profitProbability: Math.max(0, Math.min(1, profitProbability)),
    targetProbability: Math.max(0, Math.min(1, targetProbability)),
    expiryProbability: analytics.pop, maxLoss: analytics.maxLoss,
  };
}
