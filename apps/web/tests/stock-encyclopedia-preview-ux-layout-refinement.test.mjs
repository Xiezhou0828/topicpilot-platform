import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [explorer, drawer, detail, overview, styles] = await Promise.all([
  read("app/components/v2/StockExplorerPage.tsx"),
  read("app/components/v2/StockEncyclopediaDrawer.tsx"),
  read("app/components/v2/StockDetailPage.tsx"),
  read("app/components/v2/StockOverviewV1.tsx"),
  read("app/globals.css"),
]);

test("Stock Encyclopedia top area is a compact browsing tool", () => {
  assert.match(explorer, /tp-stock-explorer-page/);
  assert.match(explorer, /tp-stock-browse-meta/);
  assert.match(explorer, /stockCountLabel/);
  assert.match(explorer, /resource\.universe\.total/);
  assert.doesNotMatch(explorer, /<p className="tp-eyebrow">探索全市場<\/p>/);
  assert.doesNotMatch(explorer, /<h2 id="stock-home-title">股票清單<\/h2>/);
  assert.doesNotMatch(explorer, /<h2 id="stock-universe-title">瀏覽股票<\/h2>/);
});

test("Quick View keeps an off-canvas lifecycle and preserves the browsing page", () => {
  assert.match(explorer, /drawerClosing/);
  assert.match(explorer, /onExited={finishDrawerClose}/);
  assert.match(drawer, /onExited\?/);
  assert.match(drawer, /prefers-reduced-motion/);
  assert.match(drawer, /document\.body\.style\.overflow/);
  assert.match(styles, /tp-stock-quick-view-panel-in/);
  assert.match(styles, /tp-stock-quick-view-panel-out/);
  assert.match(styles, /tp-stock-quick-view-backdrop-in/);
  assert.match(styles, /tp-stock-quick-view-backdrop-out/);
  assert.match(styles, /\.tp-stock-encyclopedia-layer\.is-closing/);
});

test("Stock Detail uses compact identity and the governed Overview V1 sections", () => {
  for (const marker of ["StockOverviewV1", "近期訊號", "股價走勢", "技術狀態", "正式題材概況", "法人摘要"]) {
    assert.match(`${detail}\n${overview}`, new RegExp(marker));
  }
  assert.doesNotMatch(detail, /tp-stock-detail-tagline/);
  assert.match(detail, /listingLabel\(formal\?\.listing\) \?\? marketLabel\(formal\?\.market\)/);
  assert.doesNotMatch(detail, /marketLabel\(identityMarket\).*listingLabel\(formal\.listing\)/);
  assert.match(styles, /\.tp-overview-v1-main-grid\{display:grid;grid-template-columns:minmax\(0,1\.2fr\)/);
  assert.match(styles, /\.tp-overview-v1-lower-grid\{display:grid/);
});
