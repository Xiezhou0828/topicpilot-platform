import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

// CI Node does not load .ts imports by default. Exercise the actual source via our locked compiler.
const source = await readFile(new URL("../app/lib/public-browser-data.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { readPublicBrowserData } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function inBrowser(run) {
  const originalWindow = globalThis.window;
  const originalNow = Date.now;
  let now = 1_000;
  globalThis.window = {};
  Date.now = () => now;
  try {
    await run((ms) => { now += ms; });
  } finally {
    Date.now = originalNow;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
}

const minute = 60_000;

test("shares a cold public read and keeps each consumer's cancellation and values isolated", () =>
  inBrowser(async () => {
    const pending = deferred();
    const controller = new AbortController();
    let requests = 0;
    const read = { key: "sharing", load: () => { requests++; return pending.promise; } };
    const first = readPublicBrowserData({ ...read, signal: controller.signal });
    const second = readPublicBrowserData(read);
    const blocked = assert.rejects(first, (error) => error.name === "AbortError");
    controller.abort();
    pending.resolve({ count: 1 });
    await blocked;
    const result = await second;
    result.count = 2;
    assert.deepEqual(await readPublicBrowserData(read), { count: 1 });
    assert.equal(requests, 1);
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await assert.rejects(readPublicBrowserData({ ...read, signal: alreadyAborted.signal }), {
      name: "AbortError",
    });
  }));

test("returns warm then stale data; one background request notifies live consumers", () =>
  inBrowser(async (advance) => {
    let requests = 0;
    const pending = deferred();
    const updated = deferred();
    const controller = new AbortController();
    let abortedUpdates = 0;
    const read = {
      key: "stale",
      load: async () => ++requests === 1 ? { count: 1 } : pending.promise,
    };
    assert.deepEqual(await readPublicBrowserData(read), { count: 1 });
    advance(2 * minute);
    assert.deepEqual(await readPublicBrowserData(read), { count: 1 });
    assert.equal(requests, 1);
    advance(2 * minute);
    const stale = await Promise.all([
      readPublicBrowserData({ ...read, onUpdate: updated.resolve }),
      readPublicBrowserData({
        ...read, signal: controller.signal,
        onUpdate: () => { abortedUpdates++; },
      }),
    ]);
    assert.deepEqual(stale, [{ count: 1 }, { count: 1 }]);
    assert.equal(requests, 2);
    controller.abort();
    pending.resolve({ count: 3 });
    assert.deepEqual(await updated.promise, { count: 3 });
    assert.equal(abortedUpdates, 0);
    assert.deepEqual(await readPublicBrowserData(read), { count: 3 });
  }));

test("forced refresh never waits for a regular in-flight request or lets it overwrite refresh", () =>
  inBrowser(async () => {
    const original = deferred();
    const forced = deferred();
    let normalCount = 0;
    let forceCount = 0;
    const key = "forced";
    const normal = { key, load: () => { normalCount++; return original.promise; } };
    const refresh = { key, refresh: true, load: () => { forceCount++; return forced.promise; } };
    const first = readPublicBrowserData(normal);
    const [second, third] = [readPublicBrowserData(refresh), readPublicBrowserData(refresh)];
    forced.resolve({ count: 2 });
    assert.deepEqual(await second, { count: 2 });
    assert.deepEqual(await third, { count: 2 });
    original.resolve({ count: 1 });
    assert.deepEqual(await first, { count: 1 });
    assert.deepEqual(await readPublicBrowserData(normal), { count: 2 });
    assert.equal(normalCount, 1);
    assert.equal(forceCount, 1);
  }));

test("does not serve expired data, cache invalid successes, or persist failed loads", () =>
  inBrowser(async (advance) => {
    let requests = 0;
    const read = {
      key: "expiry",
      canStore: (value) => value.published,
      load: async () => {
        const next = ++requests;
        if (next === 2) throw new Error("outage");
        return { count: next, published: next !== 3 };
      },
    };
    assert.deepEqual(await readPublicBrowserData(read), { count: 1, published: true });
    advance(18 * minute);
    await assert.rejects(readPublicBrowserData(read), /outage/);
    assert.deepEqual(await readPublicBrowserData(read), { count: 3, published: false });
    assert.deepEqual(await readPublicBrowserData(read), { count: 4, published: true });
    assert.equal(requests, 4);
  }));

test("older stale data can survive a failed background update only until expiry", () =>
  inBrowser(async (advance) => {
    let requests = 0;
    const read = {
      key: "revalidation-error",
      load: async () => {
        if (++requests > 1) throw new Error("outage");
        return { count: 1 };
      },
    };
    await readPublicBrowserData(read);
    advance(4 * minute);
    assert.deepEqual(await readPublicBrowserData(read), { count: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await readPublicBrowserData(read), { count: 1 });
    assert.equal(requests, 2);
    advance(14 * minute);
    await assert.rejects(readPublicBrowserData(read), /outage/);
  }));

test("bounds cached entries and excludes values larger than four MiB", () =>
  inBrowser(async () => {
    let oversized = 0;
    const large = {
      key: "size",
      load: async () => ({ value: "a".repeat(4 * 1024 * 1024), count: ++oversized }),
    };
    assert.equal((await readPublicBrowserData(large)).count, 1);
    assert.equal((await readPublicBrowserData(large)).count, 2);

    let early = 0;
    const oldest = { key: "oldest", load: async () => ({ count: ++early }) };
    await readPublicBrowserData(oldest);
    for (let index = 0; index < 64; index++) {
      await readPublicBrowserData({ key: `other-${index}`, load: async () => ({ index }) });
    }
    assert.equal((await readPublicBrowserData(oldest)).count, 2);
  }));

test("server rendering never reuses browser entries or shares server requests", async () => {
  let calls = 0;
  const browser = { key: "SSR separation", load: async () => ({ count: ++calls }) };
  await inBrowser(() => readPublicBrowserData(browser));
  const signal = new AbortController().signal;
  const read = { ...browser, signal, load: async (received) => {
    assert.equal(received, signal);
    return { count: ++calls };
  } };
  assert.deepEqual(await Promise.all([readPublicBrowserData(read), readPublicBrowserData(read)]),
    [{ count: 2 }, { count: 3 }]);
});
