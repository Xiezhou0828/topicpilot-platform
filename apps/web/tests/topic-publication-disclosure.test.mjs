import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("Topic adapter maps transport source to field-level publication states", async () => {
  const source = await read("lib/topic-api.ts");
  for (const state of ["FORMAL", "FORMAL_NOT_WIRED", "SHADOW", "TEMPORARY", "PREVIEW", "DEFERRED", "UNAVAILABLE", "CONTRACT_GAP"]) {
    assert.match(source, new RegExp(`"${state}"`));
  }
  assert.match(source, /export function getTopicPublication/);
  assert.match(source, /topic\.score === null \? "DEFERRED"/);
  assert.match(source, /topic\.grade === null \? "DEFERRED"/);
  assert.match(source, /API 只代表 transport path/);
});

test("Topic List uses human-facing states without engineering disclosures", async () => {
  const page = await read("components/v2/TopicListPage.tsx");
  assert.match(page, /今日強度/);
  assert.match(page, /尚未提供/);
  assert.match(page, /strengthView/);
  assert.doesNotMatch(page, /<DataState state="AVAILABLE" \/>/);
  assert.doesNotMatch(page, /getTopicOverviewMeta\([^\n]*true\)/);
  assert.doesNotMatch(page, /搜尋題材、slug|slug 或|Backend|Formal|PublicationDisclosure/);
});

test("Topic Detail keeps unavailable values truthful and removes engineering copy", async () => {
  const page = await read("components/v2/TopicDetailPage.tsx");
  assert.match(page, /相對市場資料尚未提供/);
  assert.match(page, /尚未提供正式判斷/);
  assert.match(page, /題材成分/);
  assert.doesNotMatch(page, /getTopicOverviewMeta|derive.*lifecycle|calculate.*grade/i);
  assert.doesNotMatch(page, /FORMAL_NOT_WIRED|Backend|lineage|DiagnosticsSection|sourceLabel/);
});

test("Configured Topic API errors remain unavailable instead of falling back to Preview", async () => {
  const source = await read("lib/topic-api.ts");
  assert.match(source, /source: "unavailable", data: null, error: result\.error/);
  assert.match(source, /topicPreviewEnabled\(\)/);
  assert.doesNotMatch(source, /return \{ source: "synthetic-snapshot", data: getPreviewTopicRotation\(\), error: result\.error/);
});
