import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const presenter = await import(new URL("../app/lib/stock-quick-view-presenter.mjs", import.meta.url));
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [drawer, explorer] = await Promise.all([
  read("app/components/v2/StockEncyclopediaDrawer.tsx"),
  read("app/components/v2/StockExplorerPage.tsx"),
]);

test("Quick View volume is presented in lots without changing raw authority", () => {
  assert.equal(presenter.formatVolumeLots(118112000), "118,112 張");
  assert.equal(presenter.formatVolumeLots(1500), "1.5 張");
  assert.equal(presenter.formatVolumeLots(0), "0 張");
  assert.equal(presenter.formatVolumeLots(null), "—");
});

test("Quick View amplitude uses high, low, and governed previous close", () => {
  assert.equal(presenter.calculateDailyAmplitude(110, 100, 100), 10);
  assert.equal(presenter.formatAmplitude(presenter.calculateDailyAmplitude(110, 100, 100)), "10.00%");
  assert.equal(presenter.calculateDailyAmplitude(null, 100, 100), null);
  assert.equal(presenter.calculateDailyAmplitude(110, null, 100), null);
  assert.equal(presenter.calculateDailyAmplitude(110, 100, null), null);
  assert.equal(presenter.calculateDailyAmplitude(110, 100, 0), null);
  assert.equal(presenter.calculateDailyAmplitude(90, 100, 100), null);
});

test("Quick View keeps only quote, company intro, formal topics, and the analysis entry", () => {
  assert.doesNotMatch(drawer, /成交金額|turnover|成交量|振幅|MA20|MA60|EPS 共識/);
  assert.match(drawer, /公司簡介/);
  assert.match(drawer, /相關題材/);
  assert.match(drawer, /查看完整個股分析/);
  assert.match(drawer, /查看其餘/);
  assert.match(drawer, /event\.key === "Escape"/);
  assert.match(drawer, /onExited/);
  assert.match(explorer, /previousClose/);
  assert.match(explorer, /high:/);
  assert.match(explorer, /low:/);
});
