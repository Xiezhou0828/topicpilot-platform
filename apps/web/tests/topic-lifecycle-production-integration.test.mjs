import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("topic catalog consumes backend lifecycle stages and keeps non-stage states visible", async () => {
  const [api, page] = await Promise.all([
    read("lib/topic-api.ts"),
    read("components/v2/TopicListPage.tsx"),
  ]);
  assert.match(api, /lifecycle\?: TopicLifecycle/);
  assert.match(page, /lifecycleStageForOverview/);
  assert.match(page, /lifecycleForTopic\(topic\)/);
  assert.match(page, /OverviewLifecycleStage/);
  assert.match(page, /currentStageTradingDays/);
});

test("topic detail displays backend lifecycle/shadow data and has explicit pending states", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /function LifecycleSection/);
  assert.match(page, /lifecycleStageForDetail/);
  assert.match(page, /dataStatus/);
  assert.match(page, /尚未提供正式判斷/);
  assert.match(page, /<EmptyState title=/);
  assert.match(page, /階段歷程/);
  assert.doesNotMatch(page, /Backend|FORMAL_NOT_WIRED|OwnerSeededV0Section/);
});
