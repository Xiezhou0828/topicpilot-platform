import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const app = new URL("../app/", import.meta.url);

test("the original UI adapter accepts normalized FastAPI fields", async () => {
  const adapter = await readFile(new URL("lib/snapshot-adapter.ts", app), "utf8");
  for (const alias of ["close", "changePct", "volume", "dataDate", "stockName", "topicName", "groupName", "relationType"]) {
    assert.match(adapter, new RegExp(`\"${alias}\"`));
  }
  assert.match(adapter, /FastAPI \/ PostgreSQL read model/);
});

test("the retired four-stock snapshot is absent", async () => {
  await assert.rejects(readFile(new URL("lib/web_snapshot.json", app)), { code: "ENOENT" });
  await assert.rejects(readFile(new URL("../public/data/web_snapshot.json", import.meta.url)), { code: "ENOENT" });
});

test("public source does not point at the private R2 or AI workers", async () => {
  const [source, studio] = await Promise.all([
    readFile(new URL("lib/data-source.ts", app), "utf8"),
    readFile(new URL("studio/studio-client.ts", app), "utf8"),
  ]);
  assert.doesNotMatch(source, /production-mp3|r2\.dev|workers\.dev/);
  assert.doesNotMatch(studio, /workers\.dev/);
});
