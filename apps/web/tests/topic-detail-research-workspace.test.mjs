import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("Topic Detail uses the continuous research reading order", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  for (const marker of ["今日判讀", "今日強度與結構", "題材成分", "題材生命週期", "題材介紹", "歷史走勢與階段"]) {
    assert.match(page, new RegExp(marker));
  }
  assert.match(page, /aria-labelledby="topic-v1-members-title"/);
  assert.ok(page.lastIndexOf("<TodayJudgementSection") < page.lastIndexOf("<TopicStrengthSection"));
  assert.ok(page.lastIndexOf("<TopicStrengthSection") < page.lastIndexOf("<ConstituentsSection"));
  assert.ok(page.lastIndexOf("<LifecycleSection") < page.lastIndexOf("<ConstituentsSection"));
});

test("Topic Detail preserves mixed formal/deferred structure fields without browser derivation", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /topic\.status\.find/);
  assert.match(page, /尚未提供/);
  assert.match(page, /formalAbsoluteScore\(topic\)/);
  assert.doesNotMatch(page, /calculate.*score|derive.*grade|strengthScore\s*[+*/-]|topic\.score\s*\?\?/i);
});

test("Lifecycle states remain fail closed and BASE stays distinct from unavailable", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /lifecycleStageForDetail/);
  assert.match(page, /dataStatus/);
  assert.match(page, /尚未提供正式判斷/);
  assert.doesNotMatch(page, /function DiagnosticsSection|FORMAL_NOT_WIRED|leader_change_pct/);
  assert.doesNotMatch(page, /getTopicOverviewLifecycle|derive.*lifecycle/i);
});

test("Constituents stay relation-ordered and do not become browser-ranked leaders", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /角色沿用題材資料/);
  assert.match(page, /topic\.constituents\.map/);
  assert.doesNotMatch(page, /topic\.constituents\.sort\(/);
  assert.doesNotMatch(page, /leaderScore|breadthRatio\s*[+*/-]/i);
});

test("Preview and API error boundaries remain explicit", async () => {
  const [page, api, css] = await Promise.all([
    read("components/v2/TopicDetailPage.tsx"),
    read("lib/topic-api.ts"),
    read("globals.css"),
  ]);
  assert.match(page, /source === "synthetic-snapshot"/);
  assert.match(page, /歷史走勢尚未提供/);
  assert.match(page, /resource\?\.source === "unavailable"/);
  assert.match(api, /source: "unavailable", data: null, error/);
  assert.match(css, /tp-topic-v1-section/);
  assert.match(css, /@media\(max-width:720px\)/);
  assert.doesNotMatch(page, /DiagnosticsSection|工程診斷|lineage/);
});

test("Primary and secondary membership do not imply structural roles", async () => {
  const [page, api] = await Promise.all([
    read("components/v2/TopicDetailPage.tsx"),
    read("lib/topic-api.ts"),
  ]);
  assert.match(page, /<th>題材關聯<\/th><th>結構角色<\/th>/);
  assert.match(page, /membershipCopy\(member\.relationType\)/);
  assert.doesNotMatch(api, /PRIMARY:\s*"代表股"|SECONDARY:\s*"核心股"/);
  const catalogMapper = api.split("function constituentsFromCatalog")[1].split("function detailFromCatalog")[0];
  assert.match(catalogMapper, /relationType: item\.relationType,\s*role: null/);
});
