import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const root = new URL("../../../", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");
const readRoot = (path) => readFile(new URL(path, root), "utf8");

test("Preview Review zero-argument defaults are real, read-only, iterative, and port 4317", async () => {
  const [runner, config, packageJson, readme] = await Promise.all([
    readRoot("infra/scripts/preview_review.mjs"),
    readRoot("infra/scripts/preview_review_config.mjs"),
    readRoot("package.json"),
    readRoot("README.md"),
  ]);
  assert.match(runner, /DEFAULT_PREVIEW_REVIEW_PORT/);
  assert.match(runner, /DEFAULT_READ_ONLY_API_ORIGIN/);
  assert.match(config, /DEFAULT_PREVIEW_REVIEW_PORT = 4317/);
  assert.match(config, /DEFAULT_READ_ONLY_API_ORIGIN/);
  assert.match(packageJson, /"preview:review": "node infra\/scripts\/preview_review\.mjs"/);
  assert.match(readme, /npm run preview:review/);
  assert.match(readme, /localhost:4317/);
  assert.match(readme, /read-only proxy/);
});

test("Overview owns the view switch, bounded lanes, and full-width discovery", async () => {
  const [page, presentation, css] = await Promise.all([
    read("components/v2/TopicListPage.tsx"),
    read("lib/topic-presentation.ts"),
    read("components/v2/topic-list-layout-a.css"),
  ]);
  assert.match(page, />自身強度<|自身強度/);
  assert.match(page, />相對市場<|相對市場/);
  assert.match(page, /MAX_VISIBLE_MAP_TOPICS = 10/);
  assert.match(page, /mapDrawerGrade/);
  assert.match(page, /GRADE_LABELS\[strengthView\]\[mapDrawerGrade\]/);
  assert.match(page, /今日暫無題材/);
  assert.match(page, /第 \$\{topic\.lifecycle\.currentStageTradingDays\} 日/);
  assert.match(page, /搜尋題材名稱或別名/);
  assert.match(page, /setLifecycleFilter\("全部"\); setPage\(1\)/);
  assert.match(page, /setGradeFilter\("全部"\); setPage\(1\)/);
  assert.match(page, />今日強度</);
  assert.match(page, /tp-topic-v1-parent-nav/);
  assert.match(presentation, /OVERVIEW_LIFECYCLE_STAGES = \["萌芽", "發酵", "主升", "成熟", "衰退"\]/);
  assert.doesNotMatch(page, /107/);
  assert.doesNotMatch(page, /Formal daily classification|Backend 順序|搜尋題材、slug|Identity:|Relations:/);
  assert.match(css, /\.tp-topic-v1-exploration\{display:flex;flex-direction:column/);
  assert.match(css, /\.tp-topic-v1-parent-nav\{display:flex;flex-flow:row wrap/);
  assert.match(page, /TOPICS_PAGE_SIZE = 20/);
});

test("Overview V1.1 flat canvas keeps counts data-driven and stage identity restrained", async () => {
  const [page, css] = await Promise.all([
    read("components/v2/TopicListPage.tsx"),
    read("globals.css"),
  ]);
  assert.match(page, /tp-topic-v1-title-line/);
  assert.match(page, /overviewTopics\.length/);
  assert.match(page, /lane\.topics\.length} 個題材/);
  assert.match(page, /items\.length} 個題材/);
  assert.match(page, /MAX_VISIBLE_LIFECYCLE_TOPICS = 3/);
  assert.doesNotMatch(page, /題材探索/);
  assert.doesNotMatch(page, /先看今日地圖，再用探索區/);
  assert.match(css, /TASK-TOPIC-OVERVIEW-V1-1-FLAT-CANVAS-VISUAL-RECONCILIATION-001/);
  assert.match(css, /\.tp-topic-v1-lanes\{display:grid;grid-template-columns:1fr/);
  assert.match(css, /\.tp-topic-v1-lane\.tp-grade-s\{border-color:color-mix\(in srgb,#c76868 52%,transparent\);border-left-color:#c76868;background:#fbefee\}/);
  assert.match(css, /\.tp-topic-v1-lifecycle-column:nth-child\(1\)\{border-top-color/);
  assert.match(css, /\.tp-topic-v1-exploration>aside,.tp-topic-v1-explore-panel\{border:0/);
});

test("Detail V1.1 keeps three hero dimensions, truthful unavailable states, history gaps, and no diagnostics", async () => {
  const [page, presentation] = await Promise.all([
    read("components/v2/TopicDetailPage.tsx"),
    read("lib/topic-presentation.ts"),
  ]);
  assert.match(page, /自身強度/);
  assert.match(page, /相對市場/);
  assert.match(page, /生命週期/);
  assert.match(page, /題材成分/);
  assert.match(page, /相對市場資料尚未提供/);
  assert.match(page, /尚未提供正式判斷/);
  assert.match(page, /function TopicKnowledgeSection/);
  assert.match(page, /function TopicStrengthSection/);
  assert.match(page, /function LifecycleSection/);
  assert.match(page, /function HistoryLifecycleRail/);
  assert.match(page, /contiguousSegments/);
  assert.match(page, /polyline/);
  assert.doesNotMatch(page, /DiagnosticsSection|工程診斷|policy|checkpoint|lineage|FORMAL_NOT_WIRED|Backend/);
  assert.match(presentation, /if \(stage === "BASE"\) return "尚未形成"/);
  assert.match(page, /dataStatus/);
  assert.match(page, /currentStage\(lifecycle\)/);
  assert.doesNotMatch(page, /member count|題材成員.*metrics/);
});
