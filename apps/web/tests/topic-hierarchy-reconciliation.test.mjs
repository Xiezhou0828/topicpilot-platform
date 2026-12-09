import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("catalog model keeps Parent/Leaf semantics separate from Leaf state", async () => {
  const source = await read("lib/topic-api.ts");
  assert.match(source, /export type TopicCatalogNode/);
  assert.match(source, /export type TopicLeafState/);
  assert.match(source, /kind: TopicKind/);
  assert.match(source, /parents: TopicHierarchyNode\[\]/);
  assert.match(source, /children: TopicHierarchyNode\[\]/);
  assert.match(source, /catalog\.kind === "PARENT"/);
  assert.match(source, /snapshotAvailabilityReason/);
});

test("catalog composition preserves identity when Leaf state is unavailable", async () => {
  const source = await read("lib/topic-api.ts");
  assert.match(source, /const stateBySlug = new Map/);
  assert.match(source, /stateBySlug\.get\(catalog\.slug\) \?\? null/);
  assert.match(source, /catalogResult\.source !== "api"/);
  assert.match(source, /summaryFromCatalog\(catalog, stateBySlug/);
  assert.match(source, /catalog\.currentFormalSnapshot\.availability\.state/);
  assert.match(source, /Topic Catalog identity read model is unavailable/);
});

test("list surfaces use canonical parents and exclude parents from market lanes", async () => {
  const page = await read("components/v2/TopicListPage.tsx");
  assert.match(page, /filter\(\(topic\) => topic\.kind === "LEAF"\)/);
  assert.match(page, /topic\.hierarchy\.parents/);
  assert.match(page, /const parents = useMemo/);
  assert.match(page, /探索題材/);
  assert.match(page, /tp-topic-v1-count/);
  assert.match(page, /overviewTopics\.length/);
  assert.match(page, /我的關注/);
});

test("detail surfaces preserve Parent NOT_APPLICABLE and Leaf formal state boundaries", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /function Hero/);
  assert.match(page, /function TodayJudgementSection/);
  assert.match(page, /topic\.kind === "PARENT"/);
  assert.match(page, /topic\.lifecycle &&/);
  assert.match(page, /題材成分/);
  assert.match(page, /題材子分類/);
});

test("formal frontend remains fail closed and does not infer hierarchy from groupName", async () => {
  const [source, page] = await Promise.all([
    read("lib/topic-api.ts"),
    read("components/v2/TopicListPage.tsx"),
  ]);
  assert.match(source, /production 不使用 Preview 題材清單替代/);
  assert.match(source, /source === "unavailable"/);
  assert.match(source, /前端不自行補值/);
  assert.doesNotMatch(page, /topic\.topicType !== "MAJOR_GROUP"/);
  assert.match(page, /topic\.kind === "LEAF"/);
});
