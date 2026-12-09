import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [cards, detail, adapter, fixture1303, fixture1314, fixture1319, css] = await Promise.all([
  read("app/components/v2/StockResearchCards.tsx"),
  read("app/components/v2/StockDetailPage.tsx"),
  read("app/lib/stock-research-preview.ts"),
  read("app/data/research-v2/1303.json"),
  read("app/data/research-v2/1314.json"),
  read("app/data/research-v2/1319.json"),
  read("app/globals.css"),
]);

test("Company Research renders six V2-driven sections with desktop hierarchy", () => {
  for (const marker of ["公司研究概況", "產品與營收結構", "產業鏈與競爭位置", "成長與風險", "財報與法說", "研究來源與限制"]) {
    assert.match(cards, new RegExp(marker));
  }
  for (const marker of ["getResearchGroup", "RevenueDonut", "group.investments", "growthFactors", "riskFactors", "group.metrics", "managementTopics", "getOfficialSources", "fullResearch"]) {
    assert.match(cards, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(detail, /StockResearchCards companyName=\{identityName\} research=\{researchBundle\}/);
  assert.match(css, /tp-company-research-business-layout/);
  assert.match(css, /tp-company-research-growth-risk-layout/);
  for (const marker of ["tp-company-research-financial-highlights", "tp-company-research-financial-subtitle", "tp-company-research-financial-list-item", "tp-company-research-financial-forecast", "tp-company-research-other-limitations", "@media(max-width:1100px)"]) {
    assert.match(css, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("Preview adapter loads the actual 1303, 1314 and 1319 Research V2 JSON", () => {
  assert.match(adapter, /research-v2\/1303\.json/);
  assert.match(adapter, /research-v2\/1314\.json/);
  assert.match(adapter, /research-v2\/1319\.json/);
  assert.match(adapter, /CompanyResearchViewV2/);
  assert.match(fixture1303, /"schemaVersion": "company-research-view\.v2"/);
  assert.match(fixture1314, /"schemaVersion": "company-research-view\.v2"/);
  assert.match(fixture1319, /"schemaVersion": "company-research-view\.v2"/);
  assert.match(fixture1319, /"nameZh": "東陽"/);
  assert.doesNotMatch(fixture1319, /"formalTopicMutation"|"topicBoundary"/);
  assert.match(fixture1314, /investment-china-engineering/);
  assert.match(fixture1314, /metric-equity-method-loss-zhonghua-engineering-h1-2026/);
  assert.match(fixture1303, /"overviewDetails"/);
  assert.match(fixture1314, /核心業務涵蓋 AN/);
  assert.match(fixture1303, /"investmentThemes"/);
  assert.match(fixture1314, /不能把尚未揭露的專案收入視為已實現獲利/);
  assert.match(fixture1303, /"companyPosition": "INTEGRATED"/);
  assert.match(fixture1314, /"companyPosition": "UPSTREAM"/);
  assert.match(fixture1319, /"companyPosition": "MIDSTREAM"/);
});

test("1303 product lifecycle is source-backed, normalized and shown only in expanded business detail", () => {
  const publicView = JSON.parse(fixture1303);
  const catalog = publicView.groups.find((group) => group.id === "business_structure").products;
  const bibliography = publicView.groups.find((group) => group.id === "sources_and_limitations").sources;
  const sourceUrls = new Set(bibliography.map((source) => source.url));
  assert.ok(Array.isArray(catalog));
  const glass = catalog.find((item) => item.name === "低介電／低膨脹玻纖")?.lifecycle;
  const foil = catalog.find((item) => item.name === "高速高頻基板用銅箔")?.lifecycle;
  assert.equal(glass?.stage, "MASS_PRODUCTION");
  assert.equal(glass?.asOfDate, "2026-06-09");
  assert.equal(glass?.confidence, "DIRECT");
  assert.equal(foil?.stage, "ROADMAP");
  for (const lifecycle of [glass, foil]) {
    assert.ok(lifecycle.sourceEvidenceIds.length > 0);
    assert.ok(lifecycle.sourceEvidenceIds.every((url) => sourceUrls.has(url)));
  }
  for (const marker of ["ProductLifecycleStage", "normalizeProductLifecycle", "PRODUCT_LIFECYCLE_LABELS", "lifecycle?: ProductLifecycle | null"]) assert.ok(adapter.includes(marker), `missing lifecycle adapter marker: ${marker}`);
  for (const marker of ["normalizeProductLifecycle(product.lifecycle)", "產品規格與導入進度", "PRODUCT_LIFECYCLE_LABELS[lifecycle.stage]", "tp-company-research-product-lifecycle-badge"]) assert.ok(cards.includes(marker), `missing lifecycle UI marker: ${marker}`);
  assert.match(css, /tp-company-research-product-lifecycle-badge/);
});

test("Research V2 resolves only confirmed listed competitors into navigable stock links", () => {
  assert.match(cards, /CompetitorLinks/);
  assert.match(cards, /resolveCompetitor/);
  assert.match(cards, /companyStage/);
  assert.match(cards, /上游供應/);
  assert.match(cards, /中游製造／整合/);
  assert.match(cards, /下游應用／服務/);
  assert.match(cards, /tp-company-research-competitor-code/);
  assert.match(cards, /href=\{`\/stocks\/\$\{competitor\.stockId\}`\}/);
  assert.match(cards, /is-unresolved/);
  assert.doesNotMatch(cards, /<TagList items=\{chain\.competitors\}/);
  for (const marker of [
    '"1802"',
    '"1815"',
    '"6213"',
    '"6274"',
    '"1326"',
    '"6505"',
  ]) {
    assert.ok((adapter + cards).includes(marker), `missing competitor marker: ${marker}`);
  }
});

test("V2.2 keeps positioning readable and financial values high contrast", () => {
  for (const marker of [
    ".tp-company-research-overview-layout{grid-template-columns:1fr",
    ".tp-company-research-overview-facts{grid-template-columns:repeat(4",
    ".tp-company-research-competitor-link",
    ".tp-company-research-financial-table td strong{color:#292524",
  ]) {
    assert.ok(css.includes(marker), `missing V2.2 CSS marker: ${marker}`);
  }
});

test("Research UI does not expose internal evidence identifiers or infer formal topics", () => {
  assert.doesNotMatch(cards, /sourceEvidenceIds/);
  assert.doesNotMatch(cards, /formalTopic/);
  assert.doesNotMatch(cards, /研究結論與依據/);
  assert.doesNotMatch(cards, /tp-company-research-evidence-popover/);
  assert.match(cards, /tp-company-research-section-toggle/);
  assert.match(cards, /company-research-sources-content/);
  assert.doesNotMatch(cards, /查看詳細研究/);
  assert.match(css, /tp-company-research-collapsible-section/);
  assert.match(css, /tp-company-research-industry-body/);
  assert.doesNotMatch(cards, /前端保留官方網站或交易所官方入口/);
  assert.match(adapter, /source\.tier === "P2"/);
  assert.match(adapter, /FIXTURE\|INTERNAL\|TEST\|MAPPING/);
  assert.match(adapter, /fixture\|test/);
});

test("Research interactions retain all factors and degrade missing data safely", () => {
  for (const marker of ["主要產品與事業群", "上游", "中游", "下游", "競爭優勢", "競爭限制", "overviewData", "Object.values(overviewData)", "activeField.details.map", "shortDesc", "details:", "tp-company-research-donut-center", "tp-company-research-investment-list-heading", "tp-company-research-investment-detail-list", "tp-company-research-business-detail-overlay", "關閉 ✕", "investment.stockCode?.trim() || null", "investments.length ?", "mb-2 block", "tp-company-research-chain-picker", "tp-company-research-competitor-code", "ChainNode", "relatedThemes", "normalizeRelatedThemes", "RelatedThemeLinks", "相關題材：", "?tab=topics", "tp-company-research-chain-themes", "尚未提供", "InvestmentTheme", "buildInvestmentThemes", "const investmentThemes", "opportunity: {", "risk: {", "metrics: factorMetrics(growth)", "InvestmentMetricLines", "tp-company-research-growth-risk-layout", "tp-company-research-growth-risk-column", "tp-company-research-growth-risk-item", "tp-company-research-growth-risk-horizon", "whitespace-nowrap", "flex-shrink-0", "kind === \"opportunity\"", "divide-x", "成長驅動 (機會)", "主要風險 (危機)", "hidden"]) {
    assert.match(cards, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  for (const marker of ["tp-company-research-business-tabs", "tp-company-research-period-select", "查看全部", "查看詳細研究", "查看詳情 ↳", "tp-company-research-revenue-info-popover", "tp-company-research-investment-list-action", "關閉轉投資詳情", "做哪些產品，以及主要應用在哪裡。", "與公司獲利或策略布局有關的重要投資。", "公司在此產業線的位置", "目前整理出", "↗", "statusLabel", "有依據的觀察對象", "tp-company-research-factor-card", "tp-company-research-growth-risk-grid", "tp-company-research-growth-risk-matrix", "tp-company-research-matrix-header", "tp-company-research-matrix-row", "grid-cols-[20%_40%_40%]", "投資主題</span>", "潛在風險 (危機)", "🔍", "追蹤指標：", "📈 機會", "⚠️ 風險", "影響機制</span>", "涉及業務</span>", "後續觀察</span>"]) {
    assert.doesNotMatch(cards, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(cards, /tp-company-research-revenue-total/);
  assert.match(cards, /營收結構/);
  assert.match(cards, /FinancialSection/);
  assert.match(cards, /FinancialHighlights/);
  assert.match(cards, /FinancialComparison/);
  assert.match(cards, /tp-company-research-profit-table/);
  assert.match(cards, /tp-company-research-limitations/);
  assert.match(cards, /formatAmount\(dataset\.total, dataset\.unit, dataset\.currency\)/);
  assert.match(cards, /formatMetricValue\(metric\)/);
  for (const marker of ["overflow-wrap:anywhere", "@media(max-width:1180px)", "@media(max-width:680px)", "tp-company-research-growth-risk-layout", "grid-template-columns:repeat(2,minmax(0,1fr))"] ) {
    assert.match(css, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});
