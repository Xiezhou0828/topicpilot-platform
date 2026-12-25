import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../app/lib/topic-presentation.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { OVERVIEW_BASE_LABEL, OVERVIEW_LIFECYCLE_STAGES, lifecycleDisplayForOverview, lifecycleStageForOverview } =
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("published BASE is distinct from missing lifecycle, without adding another stage", () => {
  assert.equal(lifecycleDisplayForOverview({ currentStage: "BASE", dataStatus: "FORMAL_AVAILABLE" }), OVERVIEW_BASE_LABEL);
  assert.equal(lifecycleDisplayForOverview({ currentStage: "BASE", dataStatus: "AVAILABLE" }), "築底（尚未形成）");
  assert.equal(lifecycleStageForOverview("BASE"), null);
  assert.deepEqual(OVERVIEW_LIFECYCLE_STAGES, ["萌芽", "發酵", "主升", "成熟", "衰退"]);
  assert.equal(lifecycleDisplayForOverview({ currentStage: null, dataStatus: "NOT_AVAILABLE" }), null);
  assert.equal(lifecycleDisplayForOverview(undefined), null);
});

test("unknown, pending, shadow or failed lifecycle cannot become an evaluated public stage", () => {
  for (const dataStatus of ["NOT_AVAILABLE", "INSUFFICIENT_DATA", "SHADOW_AVAILABLE", "PREVIEW", "FAIL_CLOSED", "PENDING"]) {
    assert.equal(lifecycleDisplayForOverview({ currentStage: "BASE", dataStatus }), null);
    assert.equal(lifecycleDisplayForOverview({ currentStage: "MAIN_RISE", dataStatus }), null);
  }
  assert.equal(lifecycleDisplayForOverview({ currentStage: "UNKNOWN", dataStatus: "FORMAL_AVAILABLE" }), null);
  assert.equal(lifecycleDisplayForOverview({ currentStage: "MAIN_RISE", dataStatus: "FORMAL_AVAILABLE" }), "主升");
});

test("overview board reports BASE and missing separately; table and filter share the display mapping", async () => {
  const page = await readFile(new URL("../app/components/v2/TopicListPage.tsx", import.meta.url), "utf8");
  assert.match(page, /return lifecycleDisplayForOverview\(topic\.lifecycle\)/);
  assert.match(page, /const baseCount = topics\.filter\(\(topic\) => lifecycleForTopic\(topic\) === OVERVIEW_BASE_LABEL\)/);
  assert.match(page, /const unavailableCount = topics\.filter\(\(topic\) => lifecycleForTopic\(topic\) === null\)/);
  assert.match(page, /<td>\{lifecycle \?\?/);
  assert.match(page, /setLifecycleFilter\(OVERVIEW_BASE_LABEL\)/);
  assert.match(page, /lifecycleFilter === "全部" \|\| lifecycle === lifecycleFilter/);
});