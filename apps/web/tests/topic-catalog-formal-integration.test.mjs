import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("production topic catalog fails closed unless explicit Preview mode is enabled", async () => {
  const source = await read("lib/topic-api.ts");
  assert.match(source, /process\.env\.NODE_ENV === "development"/);
  assert.match(source, /process\.env\.NEXT_PUBLIC_PREVIEW_MODE === "true"/);
  assert.match(source, /NEXT_PUBLIC_ENABLE_TOPIC_PREVIEW === "true"/);
  assert.match(source, /production 不使用 Preview 題材清單替代/);
});

test("Topic Catalog owns identity and all-catalog UI is explicitly Leaf-only", async () => {
  const [source, page] = await Promise.all([
    read("lib/topic-api.ts"),
    read("components/v2/TopicListPage.tsx"),
  ]);
  assert.match(source, /export type TopicCatalogNode/);
  assert.match(source, /export type TopicLeafState/);
  assert.match(source, /\/api\/v2\/topic-catalog\?limit=500&offset=0/);
  assert.match(source, /\/api\/v2\/topics\?limit=500&offset=0/);
  assert.match(source, /summaryFromCatalog/);
  assert.match(page, /useState<GradeFilter>\("全部"\)/);
  assert.match(page, /探索題材/);
  assert.match(page, /filter\(\(topic\) => topic\.kind === "LEAF"\)/);
  assert.match(page, /topic\.hierarchy\.parents/);
  assert.match(page, /overviewTopics\.length/);
});

test("formal topic detail does not render synthetic research sections", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /source === "synthetic-snapshot"/);
  assert.match(page, /歷史走勢尚未提供/);
  assert.match(page, /resource\?\.source === "unavailable"/);
  assert.doesNotMatch(page, /DiagnosticsSection|工程診斷|lineage/);
});
