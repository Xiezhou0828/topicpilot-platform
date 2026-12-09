import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../app/lib/stock-overview-history.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { readStockOverviewHistory } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const day = 86_400_000;
const now = new Date("2026-12-09T10:00:00Z");
const bars = Array.from({ length: 366 }, (_, index) => {
  const date = new Date(Date.parse("2025-12-09") + index * day);
  return [0, 6].includes(date.getUTCDay()) ? null : { tradingDate: date.toISOString().slice(0, 10), close: index };
}).filter(Boolean);
const result = (rows, hasMore = false) => ({
  source: "api", state: null, error: null, data: { items: rows, hasMore, availabilityReason: rows.length ? null : "NO_ACCEPTED_CANONICAL_PRICE_OBSERVATIONS" },
});

test("ascending 200-observation limit does not discard the newest sessions from the one-year view", async () => {
  assert.ok(bars.length > 200);
  const requests = [];
  const signal = new AbortController().signal;
  const full = await readStockOverviewHistory(async (symbol, options) => {
    assert.equal(symbol, "2330");
    assert.equal(options.market, "TPE");
    assert.equal(options.signal, signal);
    assert.equal(options.limit, 200);
    requests.push(options);
    const matched = bars.filter((bar) => bar.tradingDate >= options.from && bar.tradingDate <= options.to);
    return result(matched.slice(0, options.limit), matched.length > options.limit);
  }, "2330", "TPE", signal, now);
  assert.equal(requests.length, 2);
  assert.equal(Date.parse(requests[1].from) - Date.parse(requests[0].to), day);
  assert.equal(full.source, "api");
  assert.deepEqual(full.data.items, bars);
  assert.equal(full.data.items.at(-1).tradingDate, "2026-12-09");
  assert.equal(full.data.items.slice(-60).length, 60);
});

test("an unexpectedly capped window is split once and still-capped windows are not shown as complete", async () => {
  let calls = 0;
  const failed = await readStockOverviewHistory(async () => {
    calls++;
    return result([], true);
  }, "2330", "TPE", new AbortController().signal, now);
  assert.equal(calls, 6);
  assert.equal(failed.source, "unavailable");
  assert.equal(failed.state, "ERROR");
});