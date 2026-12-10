import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

test("Home Overview accepts explicit null without losing partial market breadth", async () => {
  const source = await readFile(new URL("../app/lib/today-mainlines.ts", import.meta.url), "utf8");
  const tree = ts.createSourceFile("today-mainlines.ts", source, ts.ScriptTarget.ESNext, true);
  const names = new Set(["isHomeMarketOverview", "isNullableCount", "mapMarketOverview"]);
  const declarations = tree.statements.filter((node) =>
    ts.isFunctionDeclaration(node) && names.has(node.name?.text));
  assert.equal(declarations.length, names.size);
  const script = declarations.map((node) => node.getText(tree)).join("\n");
  const { isHomeMarketOverview, mapMarketOverview } = runInNewContext(
    ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
      + "\n;({ isHomeMarketOverview, mapMarketOverview });",
    {
      metadata: () => ({}),
      stateFromHomeResource: () => "FORMAL",
      commercialDataState: ({ status }) => ({ state: status }),
    },
  );

  const tpex = { market: "TWO", eligible: null, observed: null, advance: null, decline: null,
    flat: null, unavailable: null };
  const overview = {
    dataDate: "2026-12-08", updatedAt: null, dataStatus: "PARTIAL", trackedStockCount: null,
    trackedTopicCount: null, latestSnapshotTime: null, source: "FORMAL", marketHealth: null,
    breadth: [{ market: "TPE", eligible: 4, observed: 4, advance: 0, decline: 3,
      flat: 1, unavailable: 0 }, tpex],
  };
  assert.equal(isHomeMarketOverview(overview), true);
  assert.equal(isHomeMarketOverview({ ...overview, trackedStockCount: 0, trackedTopicCount: 0 }), true);
  for (const invalid of [undefined, "0", Infinity, NaN]) {
    assert.equal(isHomeMarketOverview({ ...overview, trackedStockCount: invalid }), false);
    assert.equal(isHomeMarketOverview({ ...overview, trackedTopicCount: invalid }), false);
  }
  const mapped = mapMarketOverview({
    sections: { marketOverview: overview },
    metadata: { reason: "generic preview", sectionStatuses: { marketOverview: { status: "PARTIAL", userMessage: "部分市場資料目前無法提供。" } } },
  }, false);
  assert.equal(mapped.state, "PARTIAL");
  assert.equal(mapped.reason, "部分市場資料目前無法提供。");
  assert.equal(mapped.data.trackedStockCount, null);
  assert.equal(mapped.data.breadth[0].advance, 0);
  assert.equal(overview.trackedStockCount, null);
  assert.equal(mapped.data.breadth[1].eligible, null);
  assert.equal(mapped.data.breadth[1].observed, null);
  assert.equal(mapped.data.breadth[1].unavailable, null);
});


test("Home breadth renders preserved public counts and isolates an unavailable market", async () => {
  const source = await readFile(new URL("../app/components/v2/TodayMarketPage.tsx", import.meta.url), "utf8");
  const tree = ts.createSourceFile("TodayMarketPage.tsx", source, ts.ScriptTarget.ESNext, true);
  const names = new Set(["BreadthCard", "PartialMarketBreadth"]);
  const declarations = tree.statements.filter((node) =>
    ts.isFunctionDeclaration(node) && names.has(node.name?.text));
  assert.equal(declarations.length, names.size);
  const script = declarations.map((node) => node.getText(tree)).join("\n");
  const { default: React } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const icon = () => null;
  const BreadthCard = runInNewContext(ts.transpileModule(script, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText + "\n;BreadthCard;", { React, Info: icon, ArrowUp: icon, ArrowDown: icon });
  const overview = {
    marketHealth: { status: "PARTIAL", breadthEligible: null, advance: null, decline: null, flat: null },
    breadth: [
      { market: "TPE", advance: 795, decline: 214, flat: 64, coverage: { status: "AVAILABLE" } },
      { market: "TWO", advance: null, decline: null, flat: null, coverage: { status: "UNAVAILABLE" } },
    ],
  };
  const html = renderToStaticMarkup(React.createElement(BreadthCard, { overview }));
  assert.match(html, /總家數<\/span><strong>尚未提供/);
  assert.match(html, /data-market-breadth="TPE"><span>上市<\/span><strong>上漲 795／下跌 214／平盤 64/);
  assert.match(html, /data-market-breadth="TWO"><span>上櫃<\/span><strong>廣度尚未提供/);
  const availableHtml = renderToStaticMarkup(React.createElement(BreadthCard, {
    overview: { ...overview, marketHealth: { status: "AVAILABLE", breadthEligible: 1200, advance: 800, decline: 310, flat: 90 } },
  }));
  assert.match(availableHtml, /總家數<\/span><strong>1200/);
  assert.doesNotMatch(availableHtml, /data-market-breadth/);
});

test("market overview hides redundant partial banner but keeps field and section states", async () => {
  const source = await readFile(new URL("../app/components/v2/TodayMarketPage.tsx", import.meta.url), "utf8");
  const tree = ts.createSourceFile("TodayMarketPage.tsx", source, ts.ScriptTarget.ESNext, true);
  const card = tree.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "MarketOverviewCard");
  assert.ok(card);
  const { default: React } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const skip = () => null;
  const Overview = runInNewContext(ts.transpileModule(card.getText(tree), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText + "\n;MarketOverviewCard;", {
    React, Card: "div", marketIndices: () => [], SectionHeading: skip, DatePanel: skip,
    RefreshCw: skip, IndexFactCard: skip, TurnoverFactCard: skip,
    InstitutionalFactCard: skip, DistributionCard: skip,
    BreadthCard: () => React.createElement("span", { "data-field-unavailable": true }),
    CompactDisclosure: () => React.createElement("details", { "data-section-disclosure": true }),
    MainlinesState: ({ loading, state, reason }) =>
      React.createElement("p", { "data-banner": loading ? "LOADING" : state }, reason),
  });
  const render = (state, data = {}, loading = false) => renderToStaticMarkup(React.createElement(Overview, {
    loading, refresh() {}, resource: { state, data, reason: "field coverage note", dataDate: "2026-12-08" },
  }));
  const partial = render("PARTIAL");
  assert.doesNotMatch(partial, /data-banner|field coverage note/);
  assert.match(partial, /data-field-unavailable/);
  assert.match(partial, /data-section-disclosure/);
  assert.match(render("TEMPORARY"), /data-banner="TEMPORARY"/);
  assert.match(render("STALE"), /data-banner="STALE"/);
  assert.match(render("ERROR", null), /data-banner="ERROR"/);
  assert.match(render("UNAVAILABLE", null), /data-banner="UNAVAILABLE"/);
  assert.match(render("PARTIAL", {}, true), /data-banner="LOADING"/);
});
