import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const [page, client, foundation, generated, styles] = await Promise.all([
  readFile(new URL("../app/components/v2/MarketRankingsPage.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/lib/rankings-api.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/components/v2/V2Foundation.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/lib/generated-api.d.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
]);

test("rankings has the formal route and navigation entry", () => {
  assert.match(foundation, /\["今日排行", "\/rankings"\]/);
  assert.match(page, /currentPath="\/rankings"/);
  assert.match(client, /\/api\/v2\/rankings/);
  assert.match(client, /Preview-only response shape local/);
  assert.doesNotMatch(generated, /"\/api\/v2\/rankings"/);
});

test("all required EOD categories and market scopes are explicit UI controls", () => {
  for (const label of ["漲幅排行", "跌幅排行", "成交量排行", "成交金額排行", "振幅排行", "週轉率排行", "量比排行"]) {
    assert.match(page, new RegExp(label));
  }
  for (const label of ["全部", "上市", "上櫃"]) assert.match(page, new RegExp(label));
  for (const label of ["昨量", "5日均量", "20日均量"]) assert.match(page, new RegExp(label));
});

test("browser renders backend values and does not recalculate ranking semantics", () => {
  assert.match(page, /item\.changePct/);
  assert.match(page, /item\.volumeRatioPrevious/);
  assert.match(page, /item\.volumeRatio5/);
  assert.match(page, /item\.volumeRatio20/);
  assert.doesNotMatch(page, /item\.(?:close|volume)\s*[*\/+\-]\s*item\./);
  assert.doesNotMatch(page, /new Date\([^)]*trade|setUTCDate|previous.*session/i);
});

test("unavailable fields stay visible as unavailable instead of being fabricated", () => {
  assert.match(page, /item\.turnoverRate === null \? "—"/);
  assert.match(page, /dataStatus === "UNAVAILABLE"/);
  assert.match(page, /resource\?\.error/);
  assert.doesNotMatch(page, /Preview snapshot|原本實際資料/);
});

test("the page requests and displays a fixed top 100 without pagination controls", () => {
  assert.match(client, /limit: String\(query\.limit\)/);
  assert.match(client, /offset: String\(query\.offset\)/);
  assert.match(page, /const pageSize = 100/);
  assert.match(page, /limit: pageSize/);
  assert.match(page, /offset: 0/);
  assert.doesNotMatch(page, /上一頁|下一頁|tp-rankings-pagination|setPage|page \* pageSize/);
  assert.match(page, /共 \{data\.items\.length/);
  assert.match(styles, /\.tp-rankings-table-card \.tp-table\{min-width:1380px\}/);
});

test("the UI uses a compact header, market badge, and numeric table", () => {
  assert.match(page, /hideHeader/);
  assert.match(page, /<th>市場<\/th>/);
  assert.match(page, /tp-market-badge/);
  assert.match(page, /tp-rankings-num/);
  assert.doesNotMatch(page, /完整核心欄位|sparkline|走勢|🥇|🥈|🥉/i);
  assert.match(styles, /grid-template-columns:auto minmax\(0,1fr\) auto/);
  assert.match(styles, /height:42px/);
});

test("the compact controls retain all market and ranking choices", () => {
  assert.match(page, /tp-rankings-status/);
  assert.match(page, /tp-rankings-category-row/);
  assert.match(page, /tp-rankings-basis-row/);
});
