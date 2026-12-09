import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [detail, technical, chip, css] = await Promise.all([
  read("app/components/v2/StockDetailPage.tsx"),
  read("app/components/v2/StockTechnicalAnalysisPreview.tsx"),
  read("app/components/v2/StockChipAnalysisPreview.tsx"),
  read("app/globals.css"),
]);

test("technical and chip tabs keep preview-only boundaries", () => {
  assert.match(detail, /tab === "technical"/);
  assert.match(detail, /tab === "chip"/);
  assert.match(technical, /非正式行情資料/);
  assert.match(technical, /當沖率尚未接入/);
  assert.match(chip, /非正式籌碼資料/);
  assert.match(chip, /融資餘額尚未接入/);
  assert.match(chip, /當沖率尚未接入/);
});

test("technical and chip preview visuals use scoped Taiwan market semantics", () => {
  assert.match(css, /--tp-technical-up:#d9383a/);
  assert.match(css, /--tp-technical-down:#2a8c54/);
  assert.match(css, /--tp-chip-increase:#d9383a/);
  assert.match(css, /--tp-chip-decrease:#2a8c54/);
  assert.match(css, /\.tp-chip-preview-grid/);
  assert.match(css, /\.tp-technical-preview-grid/);
});
