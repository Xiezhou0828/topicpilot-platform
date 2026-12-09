import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = await readFile(new URL("../app/components/v2/TodayMarketPage.tsx", import.meta.url), "utf8");
const tree = ts.createSourceFile("TodayMarketPage.tsx", source, ts.ScriptTarget.ESNext, true);
const exported = [
  "homeLifecycleLabel", "homeGradeLabel", "homeTopicEventLabel", "homeTopicMatches", "homeMetric",
  "MainlineMetric", "mainlineSummary", "MainlineCards", "rotationListAvailable", "RotationBalanceBar",
  "rotationPage", "rotationDetails", "RotationCard",
];

function loadHomeComponents(state = 0) {
  const declarations = tree.statements.filter((node) =>
    ts.isFunctionDeclaration(node) && exported.includes(node.name?.text));
  assert.equal(declarations.length, exported.length);
  const script = declarations.map((node) => node.getText(tree)).join("\n");
  return runInNewContext(ts.transpileModule(script, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText + "\n;({" + exported.join(",") + "});", {
    React, useState: () => [state, () => {}],
    Link: ({ children, ...props }) => React.createElement("a", props, children),
    Card: ({ children, ...props }) => React.createElement("article", props, children),
    GradeChip: () => null, SectionHeading: () => null, ChevronRight: () => null, TrendingUp: () => null,
    TrendingDown: () => null, CompactDisclosure: () => null, MainlinesState: () => null,
    formatMarketNumber: (count) => String(count),
  });
}

test("all six lifecycle labels and transition search use Traditional Chinese", () => {
  const { homeLifecycleLabel, homeTopicEventLabel, homeTopicMatches } = loadHomeComponents();
  for (const [code, label] of Object.entries({
    MAIN_RISE: "主升", FERMENTING: "發酵", SPROUTING: "萌芽", BASE: "築底", MATURE: "高檔成熟", DECLINING: "衰退",
  })) assert.equal(homeLifecycleLabel(code), label);
  const transition = {
    topic: "低軌衛星", topicSlug: "satellite", lifecycle: "DECLINING", eventType: "LIFECYCLE_TRANSITION",
    primaryEvent: "MAIN_RISE → DECLINING", fromState: { lifecycle: "MAIN_RISE" }, toState: { lifecycle: "DECLINING" },
  };
  assert.equal(homeTopicEventLabel(transition), "主升 → 衰退");
  assert.equal(homeTopicMatches(transition, "主升 衰退"), true);
  assert.equal(homeTopicMatches(transition, "主升→衰退"), true);
  assert.equal(homeTopicMatches(transition, "低軌衛星"), true);
  assert.equal(homeTopicMatches(transition, "築底"), false);
});

test("mainline renders stage streak and official metrics with no duplicate candidate or raw score", () => {
  const { MainlineCards } = loadHomeComponents();
  const html = renderToStaticMarkup(React.createElement(MainlineCards, {
    loading: false,
    resource: { state: "FORMAL", data: [{
      slug: "satellite", name: "低軌衛星", grade: "B", lifecycle: "MAIN_RISE", lifecycleCandidate: "MAIN_RISE",
      lifecycleStreakDays: 4, absoluteScore: 36.183691, relativeScore: 39.952397, stockCount: 8, formalMemberCount: 9,
      summary: "B · MAIN_RISE · 絕對強度 36.183691。",
    }] },
  }));
  assert.match(html, /主升階段 · 延續第 4 日/);
  assert.match(html, /絕對強弱<\/span><b>36\.2/);
  assert.match(html, /相對大盤<\/span><b>40\.0/);
  assert.match(html, /成分股數<\/span><b>9/);
  assert.equal((html.match(/tp-home-polish-meter/g) ?? []).length, 2);
  assert.doesNotMatch(html, /候選階段|MAIN_RISE|36\.183691/);
});

test("rotation renders six per side, stable ranks, signed decimal and full tooltip", () => {
  const { rotationPage, RotationBalanceBar, RotationCard } = loadHomeComponents(1);
  const topics = Array.from({ length: 7 }, (_, i) => ({
    topic: `題材-${i + 1}`, topicSlug: `topic-${i + 1}`, currentGrade: "B", lifecycle: "DECLINING",
    observedStockCount: 4, strengthDelta: -97.524, absoluteScore: 1.77, baselineMedian: 99.294,
  }));
  assert.equal(rotationPage(topics, 0).rows.length, 6);
  assert.equal(rotationPage(topics, 1).rows.length, 1);
  const html = renderToStaticMarkup(React.createElement(RotationCard, {
    loading: false, direction: "cooling", resource: { state: "FORMAL", data: topics },
  }));
  assert.match(html, />07<\/span>/);
  assert.match(html, /B 級 · 衰退 · 4 檔/);
  assert.match(html, /data-tone="down">-97\.5/);
  assert.match(html, /今日絕對強度：1\.8｜近 5 日中位數：99\.3｜變化：-97\.5/);
  assert.match(html, /退潮翻頁.*2 \/ 2/);
  const firstPage = loadHomeComponents().RotationCard;
  const positive = renderToStaticMarkup(React.createElement(firstPage, {
    loading: false, direction: "heating",
    resource: { state: "FORMAL", data: [{ ...topics[0], strengthDelta: 18.42 }] },
  }));
  assert.match(positive, />01<\/span>/);
  assert.match(positive, /data-tone="up">\+18\.4/);
  const balance = renderToStaticMarkup(React.createElement(RotationBalanceBar, {
    loading: false, heating: { state: "FORMAL", data: topics.slice(0, 3) }, cooling: { state: "FORMAL", data: topics },
  }));
  assert.match(balance, /30\.0%/);
  assert.match(balance, /70\.0%/);
  const unavailable = renderToStaticMarkup(React.createElement(RotationBalanceBar, {
    loading: false, heating: { state: "UNAVAILABLE", data: [] }, cooling: { state: "FORMAL", data: topics },
  }));
  assert.match(unavailable, /升溫 <b>—<\/b>/);
  assert.doesNotMatch(unavailable, /width:/);
});
