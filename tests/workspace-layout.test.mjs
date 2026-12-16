import assert from "node:assert/strict";
import { test } from "node:test";
import { renderWorkspace } from "./helpers/workspace-render.mjs";

test("stock and futures workspaces lead with one selected-instrument verdict and omit holdings", async () => {
  for (const type of ["CASH", "FUT"]) {
    const html = await renderWorkspace({ type });
    assert.doesNotMatch(html, /aria-label="Holdings portfolio"/);
    assert.equal((html.match(/aria-label="Primary contract verdict"/g) ?? []).length, 1);
    assert.ok(html.indexOf('aria-label="Primary contract verdict"') < html.indexOf("Short-term"));
    assert.match(html, /order-first min-w-0/);
  }
});

test("options show one option-aware verdict before Greeks and indicators, with model-backed strategy lenses", async () => {
  for (const type of ["CE", "PE"]) {
    const html = await renderWorkspace({ type });
    assert.equal((html.match(/aria-label="Option-aware verdict"/g) ?? []).length, 1);
    assert.doesNotMatch(html, /aria-label="Primary contract verdict"|aria-label="Holdings portfolio"/);
    assert.ok(html.indexOf('aria-label="Option-aware verdict"') < html.indexOf('aria-label="Priority option-risk metrics"'));
    assert.match(html, /Theta \/ premium \/ day/);
    if (type === "CE") assert.match(html, /Theta \/ premium \/ day<\/h4><p[^>]*>-8\.46%<\/p>/);
    assert.match(html, /Time value \/ premium/);
    assert.match(html, /Theta \/ time-decay resilience/);
    assert.match(html, /IV \/ volatility-crush resilience/);
    assert.match(html, /Modeled premium/);
    assert.match(html, /Options indicators/);
    assert.match(html, /No IV rank\/percentile/);
    assert.match(html, /<details[^>]*class="workspace-details"[^>]*><summary[^>]*>Probability, scenarios/);
  }
});

test("stale option prices keep numerical model metrics unavailable rather than inventing strategy confirmation", async () => {
  const html = await renderWorkspace({ stale: true });
  assert.match(html, /Model metrics unavailable/);
  assert.match(html, /same-day trade/);
  assert.match(html, /UNAVAILABLE/);
  assert.match(html, /Theta \/ premium \/ day<\/h4><p[^>]*>--<\/p>/);
  assert.doesNotMatch(html, /Modeled premium/);
  assert.match(html, /Option-aware verdict/);
});
