import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement as element } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComboBox } from "@heroui/react";
import ts from "typescript";

const source = await readFile(new URL("../src/components/ui/controls.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`);
const controlsModule = `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`;
const { Button, Checkbox, ComboBoxField, Fieldset, Input, SelectField, SelectItem } = await import(controlsModule);
const pagerSource = await readFile(new URL("../src/components/dashboard/paper-pager.tsx", import.meta.url), "utf8");
const pagerCompiled = ts.transpileModule(pagerSource, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) =>
  `from "${specifier === "../ui/controls" ? controlsModule : import.meta.resolve(specifier)}"`);
const { PaperPager } = await import(`data:text/javascript;base64,${Buffer.from(pagerCompiled).toString("base64")}`);
const formUrl = new URL("../src/components/dashboard/paper-order-form.tsx", import.meta.url);
const formSource = await readFile(formUrl, "utf8");
const selectionStub = `data:text/javascript;base64,${Buffer.from("export const TradingInstrumentSelection = () => null;").toString("base64")}`;
const formCompiled = ts.transpileModule(formSource, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/from "([^"]+)"/g, (_, specifier) => {
  const resolved = specifier === "../ui/controls" ? controlsModule
    : specifier === "./trading-instrument-selection" ? selectionStub
      : specifier.startsWith(".") ? new URL(`${specifier}.ts`, formUrl).href : import.meta.resolve(specifier);
  return `from "${resolved}"`;
});
const { PaperOrderForm } = await import(`data:text/javascript;base64,${Buffer.from(formCompiled).toString("base64")}`);

test("locked trading fieldsets propagate disabled state to HeroUI controls, including nested groups", () => {
  const html = renderToStaticMarkup(element(Fieldset, { disabled: true },
    element(Fieldset, { disabled: false },
      element(Button, { disabled: false }, "Review order"),
      element(Input, { name: "quantity", type: "number", disabled: false }),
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
