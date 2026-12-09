import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");
const [projection, drawer, explorer, research1303, story1303] = await Promise.all([
  read("app/lib/stock-sidebar-research.ts"),
  read("app/components/v2/StockEncyclopediaDrawer.tsx"),
  read("app/components/v2/StockExplorerPage.tsx"),
  read("app/data/research-v2/1303.json"),
  read("app/data/topic-stories-v1/1303.json"),
]);

test("sidebar projection is publication-aware and formal-topic-only", () => {
  assert.match(projection, /publicationStatus === "PUBLISHED"/);
  assert.match(projection, /approvalState !== "APPROVED"/);
  assert.match(projection, /formalTopics/);
  assert.match(projection, /relationshipSummary/);
  assert.match(projection, /ROLE_LABELS/);
  assert.match(explorer, /projectStockSidebarResearch\(item\)/);
});

test("sidebar keeps the public surface free of internal evidence states and removed blocks", () => {
  for (const marker of ["公司簡介", "相關題材", "查看其餘", "查看完整個股分析", "行情日期"]) {
    assert.match(drawer, new RegExp(marker));
  }
  for (const marker of ["UNVERIFIED", "DIRECT_FACT", "PARTICIPATION", "topic.roleCode", "topic.evidenceRefs", "成交量", "振幅", "MA20", "MA60"]) {
    assert.doesNotMatch(drawer, new RegExp(marker));
  }
});

test("current fixtures keep unpublished company research separate from approved formal topic stories", () => {
  assert.equal(JSON.parse(research1303).publicationStatus, "UNPUBLISHED");
  const story = JSON.parse(story1303);
  assert.ok(story.stories.every((item) => item.formalAssociationReference.approvalState === "APPROVED"));
  assert.equal(story.formalTopicMutation, "NO");
});
