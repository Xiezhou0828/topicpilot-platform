import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import ts from "typescript";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../app/lib/company-research-v4-view.ts", import.meta.url), "utf8");
const javascript = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const legacy = code => ({ stock: { code }, source: "legacy" });
const sandbox = { exports: {}, require: mod => mod === "./stock-api" ? { getFormalApiBaseUrl: () => "https://example.test" } : { getPreviewStockResearch: legacy } };
vm.runInNewContext(javascript, sandbox);
const { researchViewFor, privateResearchPreviewViewFor, fetchCompanyResearchV4 } = sandbox.exports;
const published = (stockCode, extra = {}) => ({ stockCode, publicationStatus: "PUBLISHED", contractVersion: "company-research-frontend.v4", displayName: "正式公司", researchAsOf: "2026-12-04", ...extra });

test("V4 supersedes a legacy stock but preserves legacy when not connected", () => {
  for (const code of ["1303", "1314", "1319"]) {
    assert.equal(researchViewFor(code, { ...published(code), publicationStatus: "NOT_CONNECTED" }).source, "legacy");
    assert.equal(researchViewFor(code, published(code)).researchId, "formal-v4-" + code);
  }
});
test("no fallback for a new stock, blocked or wrong-identity content", () => {
  assert.equal(researchViewFor("2468", null), null);
  assert.equal(researchViewFor("1303", { ...published("1303"), publicationStatus: "BLOCKED" }), null);
  assert.equal(researchViewFor("1303", published("1319")), null);
  assert.equal(researchViewFor("2468", { ...published("2468"), contractVersion: "v5" }), null);
});
test("published research fills the six existing groups, including when optional overview is absent", () => {
  const result = researchViewFor("2404", published("2404", {
    sections: { companyAndBusiness: { summary: "正式敘述" }, financialPerformance: { annualSnapshot: { revenue: 0, netIncome: null } } },
    operatingMatrix: [{ name: "事業群", products: [{ name: "主要產品" }] }],
  }));
  assert.equal(result.publicationStatus, "PUBLISHED");
  assert.equal(result.groups.length, 6);
  assert.equal(result.groups[0].positioning, "正式敘述");
  assert.equal(result.groups[1].businessGroups[0].products[0], "主要產品");
  assert.equal(result.groups[4].metrics.length, 1);
  assert.equal(result.groups[4].metrics[0].value, 0);
});
test("client asks the configured formal origin for the correct symbol", async () => {
  const signal = new AbortController().signal;
  sandbox.fetch = async (url, options) => {
    assert.equal(url, "https://example.test/api/v2/stocks/8996/research-v4");
    assert.equal(options.signal, signal);
    return { ok: true, json: async () => published("8996") };
  };
  assert.equal((await fetchCompanyResearchV4("8996", signal)).stockCode, "8996");
});

test("published shares, industry notes, paired risk and fiscal columns reach the research view", () => {
  const view = researchViewFor("9999", published("9999", {
    sections: {
      productsAndMarket: {
        revenueMixPeriod: "2025 FY",
        revenueMix: [
          { category: "Product A", value: 60, unit: "TWD_100_MILLION", share: 0.6 },
          { category: "Product B", value: 40, unit: "TWD_100_MILLION", share: 0.4 },
        ],
      },
      competitionAndPosition: { summary: "Verified competitive notes" },
      capacityAndSupply: { summary: "Verified supply notes" },
      financialPerformance: { annualSnapshot: { period: "2025 FY", unit: "TWD_100_MILLION", revenue: 100 } },
    },
    investmentThemes: [{ themeTitle: "Theme", timeHorizon: "中期", opportunity: { summary: "Opportunity", metrics: [] }, risk: { summary: "Risk", metrics: [] } }],
    finance: { historicalTable: {
      headers: [{ key: "metric", label: "財務指標" }, { key: "current_q", label: "2026第二季" }, { key: "prior_year", label: "2025第二季同期" }],
      rows: [{ metricKey: "revenue", label: "營收", unit: "TWD_100_MILLION", values: { current_q: 0, prior_year: null } }],
    } },
  }));
  const business = view.groups[1];
  assert.equal(business.revenue.datasets[0].chartEligible, true);
  assert.equal(business.revenue.datasets[0].period, "2025 FY");
  assert.equal(business.revenue.datasets[0].total, 100);
  assert.equal(view.groups[2].publishedIndustryNotes.length, 2);
  assert.equal(view.groups[2].chains, undefined);
  assert.equal(view.groups[3].investmentThemes.length, 1);
  assert.equal(view.groups[3].investmentThemes[0].risk.summary, "Risk");
  const history = view.groups[4].publishedFinancialHistory;
  assert.equal(history.columns.length, 2);
  assert.equal(history.columns[1].label, "2025第二季同期");
  assert.equal(history.rows[0].values.current_q, 0);
  assert.equal(history.rows[0].values.prior_year, null);
});

test("incomplete or mismatched revenue shares are not normalized into a full chart", () => {
  const view = researchViewFor("9999", published("9999", { sections: { productsAndMarket: {
    revenueMixPeriod: "2025 FY",
    revenueMix: [{ category: "Product A", value: 60, unit: "TWD_100_MILLION", share: 0.6 }],
  } } }));
  assert.equal(view.groups[1].revenue.datasets[0].chartEligible, false);
  assert.equal(view.groups[1].revenue.datasets[0].total, null);
});

test("private V4 uses all six official groups without granting a public publication", () => {
  const draft = {
    ...published("2330", {
      sections: { companyAndBusiness: { summary: "Private overview" } },
    }),
    publicationStatus: "UNPUBLISHED",
    previewOnly: true,
  };
  const preview = privateResearchPreviewViewFor("2330", draft);
  const formal = researchViewFor("2330", published("2330", { sections: draft.sections }));
  assert.equal(preview.publicationStatus, "UNPUBLISHED");
  assert.equal(preview.researchId, "private-preview-v4-2330");
  assert.deepEqual(preview.groups, formal.groups);
  assert.equal(preview.groups[0].positioning, "Private overview");
  assert.equal(preview.groups[4].metrics.length, 0);
  assert.equal(researchViewFor("2330", draft), null);
  assert.equal(researchViewFor("1303", { ...draft, stockCode: "1303" }).source, "legacy");
  assert.equal(privateResearchPreviewViewFor("2330", { ...draft, previewOnly: false }), null);
  assert.equal(privateResearchPreviewViewFor("2330", { ...draft, publicationStatus: "BLOCKED" }), null);
  assert.equal(privateResearchPreviewViewFor("1303", draft), null);
});