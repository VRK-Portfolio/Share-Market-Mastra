import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement as element } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComboBox, toast } from "@heroui/react";
import { fillPaperOrder, newPaperAccount } from "../src/lib/market/paper-trading.ts";
import ts from "typescript";

const source = await readFile(new URL("../src/components/ui/controls.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`);
const controlsModule = `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`;
const { Button, Checkbox, ComboBoxField, Fieldset, Input, NumberField, SelectField, SelectItem } = await import(controlsModule);
const pagerSource = await readFile(new URL("../src/components/dashboard/paper-pager.tsx", import.meta.url), "utf8");
const pagerCompiled = ts.transpileModule(pagerSource, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) =>
  `from "${specifier === "../ui/controls" ? controlsModule : import.meta.resolve(specifier)}"`);
const { PaperPager } = await import(`data:text/javascript;base64,${Buffer.from(pagerCompiled).toString("base64")}`);
const formUrl = new URL("../src/components/dashboard/paper-order-form.tsx", import.meta.url);
const formSource = await readFile(formUrl, "utf8");
const selectionStub = `data:text/javascript;base64,${Buffer.from("export const TradingInstrumentSelection = () => null;").toString("base64")}`;
const compileForm = (reactModule) => ts.transpileModule(formSource, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) => {
  const resolved = specifier === "react" && reactModule ? reactModule
    : specifier === "../ui/controls" ? controlsModule
    : specifier === "./trading-instrument-selection" ? selectionStub
      : specifier.startsWith(".") ? new URL(`${specifier}.ts`, formUrl).href : import.meta.resolve(specifier);
  return `from "${resolved}"`;
});
const { PaperOrderForm } = await import(`data:text/javascript;base64,${Buffer.from(compileForm()).toString("base64")}`);
const hooksModule = `data:text/javascript;base64,${Buffer.from(`
  let state = [], cursor = 0, effects = [];
  export function reset() { state = []; cursor = 0; effects = []; }
  export function begin() { cursor = 0; }
  export function useCallback(callback) { return callback; }
  export function useEffect(effect) { effects.push(effect); }
  export function runEffects() { const pending = effects; effects = []; return pending.map(effect => effect()); }
  export function useState(initial) {
    const index = cursor++;
    if (!(index in state)) state[index] = initial;
    return [state[index], value => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
  }
  export function useRef(initial) { return useState({ current: initial })[0]; }
`).toString("base64")}`;
const formHooks = await import(hooksModule);
const { PaperOrderForm: InteractivePaperOrderForm } = await import(
  `data:text/javascript;base64,${Buffer.from(compileForm(hooksModule)).toString("base64")}`);
const paperHookUrl = new URL("../src/components/dashboard/use-paper-trading.ts", import.meta.url);
const paperHookCompiled = ts.transpileModule(await readFile(paperHookUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) => `from "${specifier === "react" ? hooksModule
  : specifier.startsWith(".") ? new URL(`${specifier}.ts`, paperHookUrl).href : import.meta.resolve(specifier)}"`);
const { usePaperTrading: renderPaperTrading } = await import(`data:text/javascript;base64,${Buffer.from(paperHookCompiled).toString("base64")}`);

function findElement(tree, predicate) {
  if (!tree || typeof tree !== "object") return undefined;
  if (predicate(tree)) return tree;
  return [tree.props?.children].flat(Infinity).map(child => findElement(child, predicate)).find(Boolean);
}

test("locked trading fieldsets propagate disabled state to HeroUI controls, including nested groups", () => {
  const html = renderToStaticMarkup(element(Fieldset, { disabled: true },
    element(Fieldset, { disabled: false },
      element(Button, { disabled: false }, "Review order"),
      element(Input, { name: "quantity", type: "number", disabled: false }),
      element(NumberField, { label: "Units", value: 25, minValue: 25, step: 25, isDisabled: false }),
      element(SelectField, { label: "Execution", value: "PAPER", onChange() {}, disabled: false },
        element(SelectItem, { id: "PAPER", textValue: "Paper" }, "Paper")),
      element(Checkbox, { isDisabled: false }, "Authorize order"),
      element(ComboBoxField, { "aria-label": "Stock", isDisabled: false },
        element(ComboBox.InputGroup, null,
          element(Input, { "aria-label": "Stock symbol" }),
          element(ComboBox.Trigger, null, "Find stocks"))),
    ),
  ));
  assert.match(html, /<input[^>]*disabled=""/);
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];
  assert.ok(buttons.length >= 2);
  assert.ok(buttons.every(button => /\bdisabled=""/.test(button)));
  assert.match(html, /data-disabled="true"/);
});

test("HeroUI input adapter preserves native form submission and numeric validation attributes", () => {
  const html = renderToStaticMarkup(element(Input, {
    name: "quantity", "aria-label": "Quantity", type: "number", required: true,
    min: 25, step: 25, defaultValue: "50", autoComplete: "off",
  }));
  for (const attribute of ['name="quantity"', 'type="number"', 'required=""', 'min="25"', 'step="25"', 'value="50"']) {
    assert.ok(html.includes(attribute), `Missing ${attribute}`);
  }
});

test("HeroUI number fields render accessible text inputs and non-submitting steppers with lot and tick limits", () => {
  for (const [label, value, minimum, step] of [["Units", 25, 25, 25], ["Target", 125.95, 0.05, 0.05]]) {
    const html = renderToStaticMarkup(element(NumberField, {
      label, "aria-label": label, value, minValue: minimum, step,
      formatOptions: { useGrouping: false, maximumFractionDigits: 2 },
    }));
    assert.match(html, /data-slot="number-field"/);
    assert.match(html, /data-slot="number-field-input"/);
    assert.doesNotMatch(html, /type="number"/);
    assert.ok(html.includes(`value="${value}"`));
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    assert.equal(buttons.length, 2);
    assert.ok(buttons.every(button => /type="button"/.test(button)));
    assert.equal(/\bdisabled=""/.test(buttons[0]), value === minimum);
    assert.match(buttons[0], /slot="decrement"/);
    assert.match(buttons[1], /slot="increment"/);
  }
});

test("paper pagination disables only unavailable directions and hides empty navigation", () => {
  const render = (page, total) => renderToStaticMarkup(element(PaperPager, {
    page, total, onChange() {}, label: "Paper history pages",
  }));
  assert.equal(render(0, 0), "");
  for (const [page, total, previousDisabled, nextDisabled] of [
    [0, 1, true, true], [0, 3, true, false], [1, 3, false, false], [2, 3, false, true],
  ]) {
    const html = render(page, total);
    const buttons = html.match(/<button\b[^>]*>/g);
    assert.equal(buttons.length, 2);
    assert.equal(/\bdisabled=""/.test(buttons[0]), previousDisabled);
    assert.equal(/\bdisabled=""/.test(buttons[1]), nextDisabled);
    assert.match(html, new RegExp(`>${page + 1} of ${total}<`));
  }
});

test("paper order value uses contract units, not an extra lot multiplier, and withholds unavailable prices", () => {
  const instrument = {
    exchange: "NSE", tradingSymbol: "NIFTY26DEC25000CE", brokerSymbol: "NFO:NIFTY26DEC25000CE",
    underlying: "NIFTY", instrumentType: "CE", expiry: "2026-12-31", strikePrice: 25000, lotSize: 25, tickSize: 0.05,
  };
  const selection = { symbol: instrument.tradingSymbol, exchange: "NSE", product: "NRML", segment: "FNO", instrument };
  const renderValue = (changes = {}) => {
    const currentSelection = changes.selection ?? selection;
    const html = renderToStaticMarkup(element(PaperOrderForm, {
      selection, quote: { ...currentSelection, price: 250.2, tradeTime: Date.now() }, unavailable: null,
      onSelection() {}, disabled: false, busy: false, disabledReason: null, submitError: "", submitMessage: "",
      async submit() { return true; }, onSessionExpired() {}, account: null, ...changes,
    }));
    return html.match(/<output\b[^>]*aria-label="Estimated paper order value"[^>]*>([^<]*)<\/output>/)?.[1];
  };
  assert.equal(renderValue(), "₹6,255.00");
  assert.equal(renderValue({ selection: { ...selection, instrument: { ...instrument, lotSize: 50 } } }), "₹12,510.00");
  assert.equal(renderValue({ selection: { symbol: "INFY", exchange: "NSE", product: "CNC" } }), "₹250.20");
  assert.equal(renderValue({ quote: null }), "--");
  assert.equal(renderValue({ unavailable: "Waiting for a fresh live price." }), "--");
  assert.equal(renderValue({ quote: { ...selection, price: Infinity } }), "--");
});

test("paper order entry displays live defaults and submits side-specific protection without a browser dialog", async (t) => {
  const now = Date.parse("2026-11-17T10:30:00+05:30");
  t.mock.method(Date, "now", () => now);
  const selection = { symbol: "INFY", exchange: "NSE", product: "MIS" };
  for (const side of ["BUY", "SELL"]) {
    formHooks.reset();
    const instructions = [];
    const props = {
      selection, quote: { ...selection, price: 100, tradeTime: now }, unavailable: null,
      onSelection() {}, disabled: false, busy: false, disabledReason: null, submitError: "", submitMessage: "",
      async submit(instruction) { instructions.push(instruction); return true; }, onSessionExpired() {}, account: null,
    };
    const render = () => { formHooks.begin(); return InteractivePaperOrderForm(props); };
    let tree = render();
    const input = label => findElement(tree, node => node.props?.["aria-label"] === label);
    assert.equal(input("Target price (INR)").props.value, 102);
    assert.equal(input("Stop-loss price (INR)").props.value, 95);
    props.quote = { ...props.quote, price: 200 };
    tree = render();
    assert.equal(input("Target price (INR)").props.value, 204);
    assert.equal(input("Stop-loss price (INR)").props.value, 190);
    if (side === "BUY") tree.props.onSubmit({ preventDefault() {} });
    else findElement(tree, node => node.props?.className?.includes("paper-sell-button")).props.onClick();
    assert.equal(instructions.length, 1);
    assert.equal(instructions[0].side, side);
    assert.deepEqual(instructions[0].clickedQuote, { price: 200, tradeTime: now });
    props.quote = { ...props.quote, price: 300 };
    tree = render();
    assert.deepEqual(instructions[0].clickedQuote, { price: 200, tradeTime: now });
    assert.deepEqual(instructions[0].protection, side === "BUY"
      ? { targetPrice: 204, stopPrice: 190 } : { targetPrice: 196, stopPrice: 210 });
    await Promise.resolve();
  }
});

test("F&O form submits instrument-specific protection and keeps opening timing advisory", async (t) => {
  const now = Date.parse("2026-11-17T09:20:00+05:30");
  t.mock.method(Date, "now", () => now);
  for (const [instrumentType, side, protection] of [
    ["CE", "BUY", { targetPrice: 120, stopPrice: 90 }],
    ["PE", "BUY", { targetPrice: 120, stopPrice: 90 }],
    ["FUT", "SELL", { targetPrice: 99, stopPrice: 100.5 }],
  ]) {
    formHooks.reset();
    const instrument = {
      exchange: "NSE", tradingSymbol: `TEST${instrumentType}`, underlying: "NIFTY",
      brokerSymbol: `NFO:TEST${instrumentType}`, instrumentType, expiry: "2026-11-26",
      strikePrice: instrumentType === "FUT" ? null : 25000, lotSize: 25, tickSize: 0.05,
    };
    const selection = { symbol: instrument.tradingSymbol, exchange: "NSE", segment: "FNO", product: "MIS", instrument };
    const instructions = [];
    const props = {
      selection, quote: { ...selection, price: 100, tradeTime: now }, unavailable: null, now,
      onSelection() {}, disabled: false, busy: false, disabledReason: null, submitError: "", submitMessage: "",
      async submit(instruction) { instructions.push(instruction); return true; }, onSessionExpired() {}, account: null,
    };
    formHooks.begin();
    const tree = InteractivePaperOrderForm(props);
    const html = renderToStaticMarkup(element(PaperOrderForm, props));
    assert.match(html, /Observe the opening range/);
    assert.match(html, /No universally best time or optimal percentage/);
    assert.match(html, /0.5% of account equity/);
    assert.match(html, instrumentType === "FUT" ? /1% target, 0.5% stop-loss/ : /20% target, 10% stop-loss/);
    if (side === "BUY") tree.props.onSubmit({ preventDefault() {} });
    else findElement(tree, node => node.props?.className?.includes("paper-sell-button")).props.onClick();
    assert.equal(instructions.length, 1);
    assert.equal(instructions[0].quantity, 25);
    assert.deepEqual(instructions[0].protection, protection);
    await Promise.resolve();
    const carry = renderToStaticMarkup(element(PaperOrderForm, { ...props, selection: { ...selection, product: "NRML" } }));
    assert.match(carry, /intraday exit times are not mandatory/);
    assert.doesNotMatch(carry, /Observe the opening range/);
  }
});

test("paper order entry preserves custom prices, rejects blank protection and allows protection to be disabled", async (t) => {
  const now = Date.parse("2026-11-17T10:30:00+05:30");
  t.mock.method(Date, "now", () => now);
  formHooks.reset();
  const selection = { symbol: "INFY", exchange: "NSE", product: "MIS" };
  const instructions = [];
  const props = {
    selection, quote: { ...selection, price: 100, tradeTime: now }, unavailable: null,
    onSelection() {}, disabled: false, busy: false, disabledReason: null, submitError: "", submitMessage: "",
    async submit(instruction) { instructions.push(instruction); return true; }, onSessionExpired() {}, account: null,
  };
  const render = () => { formHooks.begin(); return InteractivePaperOrderForm(props); };
  let tree = render();
  const input = label => findElement(tree, node => node.props?.["aria-label"] === label);
  input("Target price (INR)").props.onChange(220);
  input("Stop-loss price (INR)").props.onChange(180);
  props.quote = { ...props.quote, price: 200 };
  tree = render();
  assert.equal(input("Target price (INR)").props.value, 220);
  assert.equal(input("Stop-loss price (INR)").props.value, 180);
  tree.props.onSubmit({ preventDefault() {} });
  assert.deepEqual(instructions[0].protection, { targetPrice: 220, stopPrice: 180 });
  await Promise.resolve();
  tree = render();
  input("Target price (INR)").props.onChange(NaN);
  tree = render();
  tree.props.onSubmit({ preventDefault() {} });
  assert.equal(instructions.length, 1);
  tree = render();
  assert.equal(findElement(tree, node => node.props?.role === "alert").props.children, "Enter valid target and stop-loss prices.");
  findElement(tree, node => node.type === Checkbox).props.onChange(false);
  tree = render();
  tree.props.onSubmit({ preventDefault() {} });
  assert.equal(instructions.length, 2);
  assert.equal(instructions[1].protection, undefined);
  await Promise.resolve();
});

test("paper BUY and SELL show a toast only after their saved fill is confirmed, never for failed or missing fills", async (t) => {
  const now = Date.parse("2026-11-17T10:30:00+05:30");
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", () => 0);
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  });
  const notification = t.mock.method(toast, "success", () => "paper-test-toast");
  const selection = { symbol: "INFY", exchange: "NSE", product: "MIS", segment: "CASH" };
  let snapshot, confirmResponse;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options?.method !== "POST") return Response.json(snapshot);
    const command = JSON.parse(options.body);
    return new Promise(resolve => { confirmResponse = () => {
      if (command.quantity === 2) { resolve(Response.json({ error: "Insufficient virtual cash." }, { status: 400 })); return; }
      if (command.quantity !== 3) snapshot = { ...snapshot, revision: snapshot.revision + 1,
        account: fillPaperOrder(snapshot.account, { ...selection, price: 125, tradeTime: now },
          command.side, command.quantity, now, command.operationId, "MARKET", { costAware: true, slippage: false }) };
      resolve(Response.json(snapshot));
    }; });
  });
  for (const [side, quantity] of [["BUY", 1], ["SELL", 1], ["BUY", 2], ["SELL", 3]]) {
    formHooks.reset();
    snapshot = { accountId: "a".repeat(64), revision: 0, account: newPaperAccount(), syncedAt: new Date(now).toISOString() };
    const paper = renderPaperTrading(true, () => assert.fail("Unexpected session expiry"));
    const cleanup = formHooks.runEffects();
    await paper.refresh();
    const previousCount = notification.mock.callCount();
    const pending = paper.submit({ type: "TRADE", ...selection, side, quantity });
    assert.equal(notification.mock.callCount(), previousCount, "Must not toast while the request is pending");
    confirmResponse();
    const confirmed = await pending;
    assert.equal(confirmed, quantity === 1);
    assert.equal(notification.mock.callCount(), previousCount + (confirmed ? 1 : 0));
    if (confirmed) {
      const { arguments: [title, options] } = notification.mock.calls.at(-1);
      assert.equal(title, `Paper ${side} completed`);
      assert.match(options.description, /1 INFY at INR 125\.00/);
    }
    cleanup.forEach(dispose => dispose?.());
  }
});
