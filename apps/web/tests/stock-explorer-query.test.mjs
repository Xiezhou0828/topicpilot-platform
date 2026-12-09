import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [page, detail, overview, client, generated, styles] = await Promise.all([
  readFile(new URL("../app/components/v2/StockExplorerPage.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/components/v2/StockDetailPage.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/components/v2/StockOverviewV1.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/lib/stock-api.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/lib/generated-api.d.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
]);

test("Stock Home uses the formal stock list adapter and deterministic code order", () => {
  assert.match(page, /fetchFormalStocks/);
  assert.match(page, /sort: "symbolAsc"/);
  assert.match(client, /\/api\/v2\/stocks\?/);
  assert.match(generated, /stocks_api_v2_stocks_get: \{/);
  assert.match(page, /\.sort\(compareCode\)/);
  assert.doesNotMatch(page, /sort === "change"|sort === "price"|sort === "volume"/);
});

test("Stock Home search and legitimate filters are bounded to the existing read model", () => {
  assert.match(page, /search: search \|\| undefined/);
  assert.match(page, /market: market === "all" \? undefined : market/);
  assert.match(page, /topic: topic \|\| undefined/);
  assert.match(page, /setSearch\(searchInput\.trim\(\)\)/);
  assert.match(page, /setTimeout\(\(\) => setSearch\(searchInput\.trim\(\)\), 250\)/);
  assert.match(client, /if \(normalizedSearch\) params\.search = normalizedSearch/);
  assert.match(client, /if \(query\.market\) params\.market = query\.market/);
  assert.match(client, /if \(query\.topic\) params\.topic = query\.topic/);
});

test("market selector keeps both supported markets through empty or filtered results", () => {
  assert.match(client, /STOCK_LIST_MARKETS = \["TPE", "TWO"\] as const/);
  assert.match(page, /<select value={market}[^\n]+STOCK_LIST_MARKETS\.map/);
  assert.match(client, /normalized === "TWO" \|\| normalized === "TPEX"/);
});

test("Preview is explicit and never replaces a configured formal API failure", () => {
  assert.match(client, /source: "synthetic-snapshot"/);
  assert.match(page, /const previewMode = resource\?\.source !== "api"/);
  assert.match(page, /題材資料尚未提供/);
  assert.match(page, /resource\.source === "unavailable"/);
  assert.doesNotMatch(page, /resource\.source === "unavailable"[\s\S]{0,300}map\(fromPreview\)/);
});

test("Stock cards open a Quick Research Drawer with independent favorites and no recommendation arrow", () => {
  assert.match(page, /<button type="button" className="tp-stock-card"/);
  assert.match(page, /setSelectedRow\(row\)/);
  assert.match(page, /StockEncyclopediaDrawer/);
  assert.doesNotMatch(page, /className="tp-stock-card" href=/);
  assert.match(page, /FavoriteStar/);
  assert.match(page, /event\.stopPropagation\(\)/);
  assert.doesNotMatch(page, /ChevronRight|Strong Buy|stop-loss|target price|recommendation/i);
  assert.match(styles, /\.tp-stock-card:hover\{transform:scale\(1\.018\)/);
  assert.match(styles, /prefers-reduced-motion:reduce/);
});

test("Stock Detail exposes the frozen five-tab information architecture", () => {
  for (const marker of ["總覽", "技術分析", "籌碼面", "公司研究", "題材關聯"]) assert.match(detail, new RegExp(marker));
  assert.match(detail, /setTab/);
  assert.match(detail, /window\.history\.replaceState/);
  assert.match(detail, /公司／股票/);
  assert.match(detail, /tp-stock-detail-back/);
  assert.doesNotMatch(detail, /trigger price|stop-loss|Strong Buy|K-line|K線|RSI|MACD/);
});

test("Overview uses the governed V1 sections and formal Topic relations", () => {
  for (const marker of ["近期訊號", "股價走勢", "技術狀態", "正式題材概況", "法人摘要", "StockOverviewV1"]) assert.match(`${detail}\n${overview}`, new RegExp(marker));
  assert.match(overview, /formal 題材|正式題材權威關聯|正式題材概況/);
  assert.match(overview, /slice\(0, 6\)/);
  assert.match(detail, /overviewTopicRelations/);
  assert.doesNotMatch(detail, /公司介紹|公司基本資料|主要業務|股票摘要|成交金額/);
});

test("Technical, Chip, Research, and Topic tabs fail honestly", () => {
  assert.match(client, /fetchFormalStockTechnical/);
  assert.match(client, /\/technical\?/);
  assert.match(detail, /籌碼資料尚未提供/);
  assert.match(detail, /StockResearchCards/);
  assert.match(detail, /tp-stock-research-tab/);
  assert.match(detail, /題材資料尚未提供/);
  assert.match(detail, /publicationStatus/);
  assert.doesNotMatch(detail, /<[^>]*>(?:外資|投信|自營商|融資|融券|EPS|PE|ROE|推薦)</);
});

test("Main Topic, Topic images, Selection VNext, and writer paths are absent", () => {
  assert.match(page, /mainTopic/);
  assert.doesNotMatch(page, /topicMain|Selection|選股|AI ranking/);
  assert.doesNotMatch(detail, /Selection|選股|AI ranking/);
  assert.doesNotMatch(`${page}\n${detail}`, /<img|backgroundImage|topic.*image/i);
  assert.doesNotMatch(client, /POST|PUT|PATCH|DELETE/);
});
