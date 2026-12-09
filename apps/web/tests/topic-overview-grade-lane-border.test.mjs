import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("Topics uses four unboxed grade lanes after its proportional S/A/B/D summary", async () => {
  const [page, css] = await Promise.all([
    read("components/v2/TopicListPage.tsx"),
    read("components/v2/topic-list-layout-a.css"),
  ]);
  assert.match(page, /const lanes = GRADE_ORDER\.map/);
  assert.ok(page.indexOf("tp-topic-grade-distribution") < page.indexOf("tp-topic-v1-lanes"));
  assert.match(page, /flexGrow: items\.length/);
  assert.match(page, /unavailableCount = topics\.length - evaluatedCount/);
  assert.match(page, /MAX_VISIBLE_MAP_TOPICS = 10/);
  assert.match(page, /lane\.topics\.slice\(0, MAX_VISIBLE_MAP_TOPICS\)/);
  assert.match(page, /顯示 \{Math\.min\(lane\.topics\.length, MAX_VISIBLE_MAP_TOPICS\)\}/);
  assert.match(page, /查看全部 →/);
  assert.doesNotMatch(page, /tp-topic-v1-more-card/);
  assert.match(css, /\.tp-topic-v1-lane\{border:0;border-bottom:1px/);
});

test("Topics uses the shared accessible loader with configurable captions", async () => {
  const [page, stage, css] = await Promise.all([
    read("components/v2/TopicListPage.tsx"),
    read("components/v2/TodayMarketLoadingStage.tsx"),
    read("components/v2/today-market-loading-stage.css"),
  ]);
  assert.match(page, /<TodayMarketLoadingStage title="正在載入題材總覽" captions=\{TOPIC_LOADING_CAPTIONS\} ariaLabel=/);
  assert.match(stage, /title\?: string/);
  assert.match(stage, /captions\?: readonly string\[\]/);
  assert.match(stage, /ariaLabel\?: string/);
  assert.match(stage, /role="status" aria-label=\{ariaLabel \?\? title\}/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test("Topics keeps the horizontal lifecycle track, full-width filters, and twenty-row semantic table", async () => {
  const [page, css] = await Promise.all([
    read("components/v2/TopicListPage.tsx"),
    read("components/v2/topic-list-layout-a.css"),
  ]);
  assert.ok(page.indexOf("<TopicMap topics=") < page.indexOf("<LifecycleBoard topics="));
  assert.ok(page.indexOf("<LifecycleBoard topics=") < page.indexOf("<ParentNav parents="));
  assert.match(css, /\.tp-topic-v1-lifecycle-board\{grid-template-columns:repeat\(5,minmax\(148px,1fr\)\);overflow-x:auto/);
  assert.match(css, /\.tp-topic-v1-parent-nav\{display:flex;flex-flow:row wrap/);
  assert.match(page, /className="tp-topic-chips" role="group" aria-label="強度篩選"/);
  assert.match(page, /className="tp-topic-chips" role="group" aria-label="生命週期篩選"/);
  assert.match(page, /TOPICS_PAGE_SIZE = 20/);
  assert.match(page, /Math\.min\(pageCount, page\)/);
  assert.match(page, /filteredTopics\.slice\(\(activePage - 1\) \* TOPICS_PAGE_SIZE, activePage \* TOPICS_PAGE_SIZE\)/);
  assert.match(page, /<table className="tp-topic-overview-table"/);
  assert.match(page, /<tbody>\{pageTopics\.map/);
  assert.match(page, /<details className="tp-topic-source-footer">/);
  assert.match(page, /aria-label="題材清單分頁"/);
});