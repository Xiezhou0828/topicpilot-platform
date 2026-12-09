import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("public frontend no longer bundles four synthetic issuers", async () => {
  await assert.rejects(readFile(new URL("../app/lib/web_snapshot.json", import.meta.url)), { code: "ENOENT" });
  await assert.rejects(readFile(new URL("../public/data/web_snapshot.json", import.meta.url)), { code: "ENOENT" });
});

test("formal Preview path remains the only market-data source", async () => {
  const source = await readFile(new URL("../app/lib/data-source.ts", import.meta.url), "utf8");
  assert.match(source, /FastAPI read model/);
  assert.doesNotMatch(source, /web_snapshot\.json/);
});
