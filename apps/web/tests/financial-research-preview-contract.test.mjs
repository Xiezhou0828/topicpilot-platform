import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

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

test("Stock Detail keeps the legacy financial readout without overriding a published V4 research package", () => {
  assert.match(detail, /fetchFinancialResearchReadout/);
  assert.match(detail, /financialReadout=\{researchBundle\?\.inputSchemaVersion === "company-research-frontend\.v4" \? null : financialReadout\}/);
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


test("PASS financial metrics distinguish missing values from reported zero", () => {
  const tree = ts.createSourceFile("StockResearchCards.tsx", cards, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);
  const names = new Set(["formatApiAmount", "apiFinancialMetrics"]);
  const declarations = tree.statements.filter((node) => ts.isFunctionDeclaration(node) && names.has(node.name?.text));
  assert.equal(declarations.length, names.size);
  const script = ts.transpileModule(declarations.map((node) => node.getText(tree)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const project = runInNewContext(script + "\napiFinancialMetrics;", {
    API_METRIC_LABELS: {}, apiStatementLabel: () => "Income statement", formatPeriod: (period) => period,
  });
  const projectValues = (values) => Array.from(project({ summary: { metrics: values.map((value, i) => ({
    metric: "revenue", unit: "BASE_CURRENCY", currency: "TWD", statement: "income_statement",
    validation_status: "PASS", period_label: String(i), value,
  })) } }).metrics, (metric) => metric.value);
  assert.deepEqual(projectValues([null, "", "   ", "\t", "invalid", 0, "0", "100000000"]), [0, 0, 1]);
});
