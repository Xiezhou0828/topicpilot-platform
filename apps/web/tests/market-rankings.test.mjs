import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const [page, client, route, foundation, generated, polishCss] = await Promise.all([
  readFile(new URL("../app/components/v2/MarketRankingsPage.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/lib/rankings-api.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/api/market-rankings/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/components/v2/V2Foundation.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/lib/generated-api.d.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/components/v2/market-rankings-polish.css", import.meta.url), "utf8"),
]);

test("rankings has the formal route, navigation entry, and live server route", () => {
  assert.match(foundation, /\["今日排行", "\/rankings"\]/);
  assert.match(page, /currentPath="\/rankings"/);
  assert.match(client, /\/api\/v2\/rankings/);
  assert.match(client, /\/api\/market-rankings/);
  assert.match(client, /Preview-only response shape local/);
  assert.doesNotMatch(generated, /"\/api\/v2\/rankings"/);
});

test("only live-backed ranking boards are shown without pending tabs", () => {
  for (const label of [
    "漲幅排行",
    "跌幅排行",
    "成交量排行",
    "振幅排行",
    "開低走高",
    "漲停強勢",
    "季線強勢",
    "高價股",
  ]) {
    assert.match(page, new RegExp(label));
  }
  assert.doesNotMatch(page, /待接入|週轉率|量比|成交金額/);
  for (const label of ["全部", "上市", "上櫃"]) assert.match(page, new RegExp(label));
});

test("server route aggregates real official /api/v2/stocks EOD fields and keeps missing metrics null", () => {
  assert.match(route, /\/api\/v2\/stocks\?limit=1000&offset=0/);
  assert.match(route, /turnoverRate:\s*null/);
  assert.match(route, /volumeRatioPrevious:\s*null/);
  assert.match(route, /volumeRatio5:\s*null/);
  assert.match(route, /volumeRatio20:\s*null/);
  assert.match(route, /tradingValue:\s*turnover/);
});

test("table renders graphic-only daily candlestick, flat black line for open==close, and 3-state locked-board sorting", () => {
  assert.match(page, /DailyCandleSvg/);
  assert.match(page, /當日K棒/);
  assert.match(page, /isFlatBody/);
  assert.match(page, /#26221e/);
  assert.match(page, /matchesBoardMembership/);
  assert.match(page, /lockedBoardRows/);
  assert.match(page, /tp-rk-limit-price is-up/);
  assert.match(page, /tp-rk-limit-price is-down/);
  assert.doesNotMatch(
    page,
    /tp-rk-pulse-strip|tp-rk-header|盤後台股全市場強弱與量價排行|tp-rk-candle-val|is-primary-col|開 \/ 高 \/ 低|tp-rk-vol-bar|tp-rk-limit-mark|tp-rk-limit-pct/,
  );
  assert.match(polishCss, /\.tp-rk-limit-price\.is-up/);
  assert.match(polishCss, /\.is-sorted-col/);
  assert.match(polishCss, /\.tp-rk-candle-svg/);
});
