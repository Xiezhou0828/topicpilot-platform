import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [api, detail, cards, css] = await Promise.all([
  read("app/lib/financial-research-api.ts"),
  read("app/components/v2/StockDetailPage.tsx"),
  read("app/components/v2/StockResearchCards.tsx"),
  read("app/globals.css"),
]);

test("Company Research Preview has a read-only financial API contract", () => {
  assert.match(api, /financial-summary/);
  assert.match(api, /financial-coverage/);
  assert.match(api, /financial-statements/);
  assert.match(api, /financial-research-status/);
  assert.match(api, /source: "api" \| "unavailable"/);
  assert.match(api, /cache: "no-store"/);
  assert.match(api, /available_periods/);
});

test("Stock Detail passes financial readout into the company-first research view", () => {
  assert.match(detail, /fetchFinancialResearchReadout/);
  assert.match(detail, /financialReadout=\{financialReadout\}/);
  assert.match(cards, /financialReadout\?: FinancialResearchReadout/);
  assert.match(cards, /FinancialHighlights/);
  assert.match(cards, /forecastText/);
  assert.match(cards, /tp-company-research-financial-forecast/);
  assert.match(cards, /FinancialComparison/);
  assert.match(cards, /tp-company-research-financial-table-row/);
  assert.match(cards, /部門損益與結構補充/);
  assert.doesNotMatch(cards, /<CollapsibleSection number="05"/);
  assert.doesNotMatch(cards, /<CollapsibleSection number="06"/);
  assert.doesNotMatch(cards, /tp-company-research-other-limitations/);
  assert.doesNotMatch(cards, /FinancialApiStatusNote/);
  assert.doesNotMatch(cards, /RealFinancialReadiness/);
  assert.doesNotMatch(cards, /EpsBridgeReadout/);
  assert.doesNotMatch(cards, /目前沒有可直接呈現的官方財報數值/);
  assert.match(css, /Section 05: financial facts/);
  assert.match(css, /tp-company-research-financial-list-item/);
  assert.match(css, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
});
