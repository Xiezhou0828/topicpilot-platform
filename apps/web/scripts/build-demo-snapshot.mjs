import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const retiredPaths = [
  path.resolve(here, "../app/lib/web_snapshot.json"),
  path.resolve(here, "../public/data/web_snapshot.json"),
];

for (const file of retiredPaths) {
  try {
    await access(file);
    console.error(`Retired demo snapshot still exists: ${file}`);
    process.exitCode = 1;
  } catch {
    // Expected: the old four-stock snapshot must stay absent.
  }
}

if (process.exitCode) process.exit();
console.log("Bundled demo snapshots are retired; Preview uses the formal FastAPI read model.");
