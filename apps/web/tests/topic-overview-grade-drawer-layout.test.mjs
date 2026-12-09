import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const app = new URL("../app/", import.meta.url);
const read = (path) => readFile(new URL(path, app), "utf8");

test("Grade Drawer keeps a fixed D-density topic row and scrolls only its list body", async () => {
  const [page, css] = await Promise.all([
    read("components/v2/TopicListPage.tsx"),
    read("globals.css"),
  ]);

  assert.match(page, /data-drawer-kind=\{kind\}/);
  assert.match(page, /<TopicDrawer kind="map"/);
  assert.match(page, /mapDrawerTopics\.map\(\(topic\) => <MapCard/);

  assert.match(css, /\.tp-topic-v1-drawer\[data-drawer-kind="map"\]\{display:flex;flex-direction:column;min-height:0\}/);
  assert.match(css, /\.tp-topic-v1-drawer\[data-drawer-kind="map"\] \.tp-topic-v1-drawer-header\{position:sticky;top:0;z-index:2;flex:0 0 auto/);
  assert.match(css, /\.tp-topic-v1-drawer\[data-drawer-kind="map"\] \.tp-topic-v1-drawer-search\{position:sticky;top:0;z-index:2;flex:0 0 auto/);
  assert.match(css, /\.tp-topic-v1-drawer\[data-drawer-kind="map"\] \.tp-topic-v1-drawer-body\{display:flex;flex:1 1 auto;flex-direction:column;min-height:0;gap:7px;overflow-y:auto;overflow-x:hidden/);
  assert.match(css, /\.tp-topic-v1-drawer\[data-drawer-kind="map"\] \.tp-topic-v1-drawer-body>\.tp-topic-v1-map-card\{display:grid;flex:0 0 38px;flex-shrink:0;height:38px;min-height:38px;box-sizing:border-box;gap:6px;border-radius:7px;padding:10px 11px;overflow:hidden;font-size:13px\}/);
});
