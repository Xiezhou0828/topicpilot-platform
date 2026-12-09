import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [foundation, explorer, drawer, detail, overview, api, css] = await Promise.all([
  read("app/components/v2/V2Foundation.tsx"),
  read("app/components/v2/StockExplorerPage.tsx"),
  read("app/components/v2/StockEncyclopediaDrawer.tsx"),
  read("app/components/v2/StockDetailPage.tsx"),
  read("app/components/v2/StockOverviewV1.tsx"),
  read("app/lib/stock-api.ts"),
  read("app/globals.css"),
]);

test("股票圖鑑 replaces the old Stock label without inventing Market Ranking", () => {
  assert.match(foundation, /\["股票圖鑑", "\/stocks"\]/);
  assert.doesNotMatch(foundation, /\["市場排行"/);
  assert.doesNotMatch(explorer, /Stock Home|Stock Universe|Formal Stock read model|Formal read model|Preview mode/);
});

test("Stock Encyclopedia cards keep browsing context and open a reusable Quick View Drawer", () => {
  for (const marker of ["searchInput", "setMarket", "setTopic", "favoriteOnly", "selectedRow", "StockEncyclopediaDrawer", "setSelectedRow(row)"]) assert.ok(explorer.includes(marker), marker);
  assert.match(explorer, /<button type="button" className="tp-stock-card"/);
  assert.doesNotMatch(explorer, /className="tp-stock-card" href=/);
  assert.match(drawer, /presentation = "overlay"/);
  assert.match(drawer, /查看完整個股分析/);
  assert.match(drawer, /event\.key === "Escape"/);
  assert.match(drawer, /previousFocus\?\.focus/);
});

test("Quick View uses the governed company and formal-topic projection", () => {
  for (const marker of ["公司簡介", "相關題材", "查看其餘", "tp-stock-encyclopedia-quote", "正式題材"]) {
    assert.match(drawer, new RegExp(marker));
  }
  for (const marker of ["交易摘要", "技術摘要", "成交量", "振幅", "站上 MA20", "站上 MA60", "EPS 共識", "AI 投資評分"]) {
    assert.doesNotMatch(drawer, new RegExp(marker));
  }
  assert.match(api, /topicRoleLabel/);
  assert.match(explorer, /projectStockSidebarResearch/);
  assert.doesNotMatch(drawer, /Stock Detail|總覽.*技術分析.*籌碼面/);
});

test("Stock Overview V1 presents formal overview surfaces without the old encyclopedia blocks", () => {
  for (const marker of ["近期訊號", "股價走勢", "技術狀態", "正式題材概況", "法人摘要", "1 個月", "3 個月", "6 個月", "1 年", "待正式序列"]) {
    assert.match(overview, new RegExp(marker));
  }
  assert.match(detail, /<StockOverviewV1/);
  assert.doesNotMatch(detail, /tp-stock-detail-tagline/);
  for (const marker of ["公司介紹", "公司基本資料", "主要業務", "股票摘要"]) assert.doesNotMatch(detail, new RegExp(marker));
  for (const marker of ["總覽", "技術分析", "籌碼面", "公司研究", "題材關聯"]) assert.match(detail, new RegExp(marker));
  assert.match(overview, /不使用 AI 推導/);
  assert.match(overview, /real-observed-close/);
  assert.match(overview, /未套用除權息調整/);
  assert.match(overview, /MA20/);
  assert.match(detail, /topicRoleLabel/);
});

test("Drawer and Overview layout remain responsive and internally scrollable", () => {
  assert.match(css, /width:clamp\(360px,38vw,640px\)/);
  assert.match(css, /\.tp-stock-encyclopedia-body\{[^}]*min-height:0[^}]*overflow-y:auto/);
  assert.match(css, /\.tp-stock-detail-overview\{grid-template-columns:minmax\(0,1\.15fr\)/);
  assert.match(css, /\.tp-overview-v1-main-grid\{display:grid;grid-template-columns:minmax\(0,1\.2fr\)/);
  assert.match(css, /\.tp-overview-v1-lower-grid\{display:grid/);
  assert.match(css, /@media\(max-width:720px\)/);
});
