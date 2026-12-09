import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import ts from "typescript";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const readApp = (file) => readFileSync(join(appRoot, file), "utf8");

function loadAppFile(file, resolve = () => undefined) {
  const require = createRequire(join(appRoot, file));
  const loaded = { exports: {} };
  const js = ts.transpileModule(readApp(file), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  runInNewContext(js, { module: loaded, exports: loaded.exports, require: (name) => resolve(name) ?? require(name) }, { filename: file });
  return loaded.exports;
}

const research = loadAppFile("app/lib/stock-research-preview.ts");
const view = research.getPreviewStockResearch("1303");

function render(states, researchView = view, companyName = "南亞") {
  const indexes = new Map();
  const useState = (initial) => {
    const frame = new Error().stack.split("\n").slice(2).find((line) => line.includes("StockResearchCards"));
    const component = frame?.trim().match(/at (\S+)/)?.[1];
    const index = indexes.get(component) ?? 0;
    indexes.set(component, index + 1);
    return [states[component]?.[index] ?? (typeof initial === "function" ? initial() : initial), () => {}];
  };
  const Link = ({ href, children, ...props }) => React.createElement("a", { href, ...props }, children);
  const icons = new Proxy({}, { get: () => () => null });
  const { StockResearchCards } = loadAppFile("app/components/v2/StockResearchCards.tsx", (name) => {
    if (name === "next/link") return Link;
    if (name === "lucide-react") return icons;
    if (name === "react") return { ...React, useState };
    if (name.endsWith("stock-research-preview")) return research;
  });
  return renderToStaticMarkup(React.createElement(StockResearchCards, { companyName, research: researchView, financialReadout: null }));
}

test("1303 public-only projection preserves v75 default and expanded research rendering", () => {
  // Hashes captured before detaching the old source package; no private data or
  // old research package is loaded by this acceptance test.
  for (const [state, expected] of [
    [{}, "b4aa6b3d682ff692b8be6dd918b2736f9fc0e91be4b4f26fda8b611c6c4d7394"],
    [{ OverviewSection: ["營運模式"] }, "93d5dd18356ac14584ee97f6dc1199a9d8304ae44d337f4f6aca27567a3648ff"],
    [{ OverviewSection: ["核心業務"] }, "9298c14d2437a62d82add93d127804330688fa0f59bea442831e21b78f47cf48"],
    [{ OverviewSection: ["主要產品與服務"] }, "3e05afca03e676d9c7b2ab3370f10b65ed2a0282c7ee80fbaf52bdd18ad25465"],
    [{ OverviewSection: ["產業角色"] }, "c60e3b7f435f4233415fc67fcf38d8ad368bbacca4659e734b52e063b8bd9cfe"],
    [{ SourcesSection: [true] }, "c4fb49735e7ed2514f1d0a190e051641dbf1579ece890ffeb69824aa3f5ab7c5"],
    [{ BusinessSection: ["electronic-materials"] }, "57e69660a61f649388a9fc37769b693ac10322c5e9286e6390441506ad8a98f0"],
    [{ BusinessSection: ["chemical"] }, "44bda640a9cdc27a1d9b662fc5cb98018de45e2ddb63c099059b82a83f896745"],
    [{ BusinessSection: ["polyester"] }, "09bfd1583454d175ab2e21b2ab728802aeed78d59833a28c8ca6f78cfa90ea86"],
    [{ BusinessSection: ["plastic-products"] }, "651e25fa78ad4f4709e11c3270181d14d0d09be1722c39fb6edd356753bf9d45"],
    [{ BusinessSection: [null, "南亞科技"] }, "732bbbf1cbf3ef27249a7a054824f18ee5b46f0df07630f6f2452de9af4214a7"],
    [{ BusinessSection: [null, "台塑石化"] }, "5c045209a170df7c2175d6cde8243d11ef180fcc69be3657174455a349dd01da"],
    [{ BusinessSection: [null, "南亞電路板"] }, "a9f8881637e5e7e1f04c0c50452fac07ef8efe1fa47862c3b4ef011b134aa633"],
    [{ IndustrySection: ["chain-chemical"] }, "890d74b34132ae39d5169ceeba247c87fc693dce2a19d4cc37635b49437f1960"],
    [{ IndustrySection: ["chain-polyester"] }, "acd9a3fc9519aab14476ed54c5d1313a5cb3814f22cb3a5fea0c5bd1477be402"],
  ]) {
    assert.equal(createHash("sha256").update(render(state)).digest("hex"), expected, JSON.stringify(state));
  }
});

test("the 1303 fixture carries no original package or internal-source identifiers", () => {
  const adapter = readApp("app/lib/stock-research-preview.ts");
  const fixture = readApp("app/data/research-v2/1303.json");
  assert.doesNotMatch(adapter, /\/reports\/|research_package\.json/);
  assert.doesNotMatch(fixture, /1303-P[1-3]-\d+|"evidenceIds"|"sourceSection"|"sourceCommitSha"|"ownerReviewStatus"|"governance"|"topicSuggestions"/i);
  const official = research.getOfficialSources(view);
  const documentUrls = new Set(official.map((source) => source.url));
  assert.equal(official.length, 10);
  for (const url of documentUrls) {
    const publicUrl = new URL(url);
    assert.equal(publicUrl.protocol, "https:");
    assert.match(publicUrl.hostname, /^(www|ccl)\.npc\.com\.tw$/);
    assert.equal(publicUrl.username || publicUrl.password, "");
  }
  const products = research.getResearchGroup(view, "business_structure").products;
  const life = products.filter((product) => product.lifecycle).map((product) => product.lifecycle);
  assert.ok(life.length > 0);
  for (const lifecycle of life) {
    assert.ok(research.normalizeProductLifecycle(lifecycle));
    assert.ok(lifecycle.sourceEvidenceIds.every((reference) => documentUrls.has(reference)));
  }
});


const otherStocks = {
  "1314": [
    [{},"d259285d4b6c109d2ce9d38654f178e840c1ae53ee06ab5d82d7308ff2f19c0d"],
    [{"SourcesSection":[true]},"f529f3dd20da53c50312f23092337bc73e9fff6ae8387c42e04de4a241084cab"],
    [{"OverviewSection":["營運模式"]},"6a6d780485cbe5c1ef0bdf7862012d989078ef6ffb1483db8d52390bdfadc99d"],
    [{"OverviewSection":["核心業務"]},"f6672207316edee28bb2dcede555ff15f1bc5d2c4fc3e5699f5670b1ab7d9d7e"],
    [{"OverviewSection":["主要產品與服務"]},"0f8ba2234238b666173dde49493ccd91a54bf98d5ba4d9f364568051a07b75f7"],
    [{"OverviewSection":["產業角色"]},"ea9a4a114bdca93c2ff9c9c99f93c663217213112a4614df7ada1bec94359588"],
    [{"BusinessSection":["an"]},"899157c3b75feae9b31fb55cb39a4ecb3858ffd671c535e6f8d51d74f8760ab0"],
    [{"BusinessSection":["cpl"]},"b3687e916c8443fdb6437f36ba8e00ade05b8a9fd6f6c79f1a45480ccae06bd2"],
    [{"BusinessSection":["nylon"]},"95d4d3a4066a7c6b61e79473f7c82048c4d5e6870b1ae237c3180b6312ce6232"],
    [{"BusinessSection":["opp"]},"9506c6aa18e967672fe5e50f0c8f21dbaa132fb9ca1fc685e9107981d4f5e987"],
    [{"BusinessSection":["asset-activation"]},"e22bb916035293d71c9c79456e771f83b734f8903f3c955c233607dfec038494"],
    [{"BusinessSection":[null,"investment-china-engineering"]},"5cb0efa7b0ad2daa906b0b438a3a1337a0ca26f41640daefa4d512550896406d"],
    [{"IndustrySection":["chain-an"]},"d259285d4b6c109d2ce9d38654f178e840c1ae53ee06ab5d82d7308ff2f19c0d"],
    [{"IndustrySection":["chain-cpl"]},"e107261e74e2c4d4949a84e9429672ca649cd5769788eae0156d6b55d52f27e9"],
    [{"IndustrySection":["chain-asset-activation"]},"6c95481b784019b0fd07679bdcd878211110b250afe1167c0098a77051498084"],
  ],
  "1319": [
    [{},"3c521a3b53ef9310512d87aebed81193236eead78a21f50d67a1bba9519229be"],
    [{"SourcesSection":[true]},"3fd958338e6f7d9139978ad04365b3d7728676651fe17045604a72c6a0ed5070"],
    [{"OverviewSection":["營運模式"]},"30b350244b5d305cf130b871b5f6f8bdcdf87b55ed91aa47d0185d799782c72e"],
    [{"OverviewSection":["核心業務"]},"99498b54957cdd788d6cc3688e4aeff028a7fd9d1b994f9dbc0f50c43a92d032"],
    [{"OverviewSection":["主要產品與服務"]},"a196b7df4126a39c41a0ba9224f153cef946e8d34079e231ad7a37f6e41e16e9"],
    [{"OverviewSection":["產業角色"]},"9dafe65bd2ecabcfaa88676c27b9ce3e5d4c26fbd808aba2dd8c39d1f57c8584"],
    [{"BusinessSection":["am"]},"683189ac9602b5b89a0c8ea2b1dee36491dfe6dab8666a94888c14ae051645f6"],
    [{"BusinessSection":["oem"]},"1939738f7ecaedafb8af6ac3d9b250dda2d091d2783beade149498ccbabacf92"],
    [{"BusinessSection":["rd-and-new-products"]},"2fa3c9ae5b69b5cf712a6f0a9bd9968eceb689ff742c9398c253bf9843048dff"],
    [{"BusinessSection":[null,"ru-yang"]},"7444d8848e5d7d7de81c89d3e444af1551d4f0a7906dd9a8a4875b284865f3e1"],
    [{"BusinessSection":[null,"tong-yang-holding"]},"2d0bd1f166284b3ba69f1e4e9e495cacb7c3d3c0c23d9e583db13c792fa1a7f4"],
    [{"BusinessSection":[null,"how-bond"]},"11f9aa9cb36eee1a41e83ad4569e96c2a59674744e1330a4c723aeb9a9335b28"],
    [{"IndustrySection":["am-aftermarket-chain"]},"3c521a3b53ef9310512d87aebed81193236eead78a21f50d67a1bba9519229be"],
    [{"IndustrySection":["oem-vehicle-chain"]},"6b36355ff6c77d05c1382ee4f98c83b076303107ad71df6d81029b4a90a3d37f"],
    [{"IndustrySection":["smart-vehicle-chain"]},"63b97cbaf39e2739ab47d1f7381f1704bcbaba12336a37689b06349022068d44"],
  ],
};

test("1314 and 1319 public-only projections preserve default and interactive research rendering", () => {
  for (const [code, states] of Object.entries(otherStocks)) {
    const projection = research.getPreviewStockResearch(code);
    assert.ok(projection);
    for (const [state, expected] of states) {
      const output = render(state, projection, projection.stock.nameZh);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected, code + " " + JSON.stringify(state));
    }
  }
});

test("1314 and 1319 keep only public bibliography links, not research governance or internal evidence", () => {
  for (const [code, hosts, expected] of [
    ["1314", ["www.cpdc.com.tw", "mopsov.twse.com.tw", "doc.twse.com.tw"], 7],
    ["1319", ["www.tyg.com.tw"], 5],
  ]) {
    const fixture = readApp(`app/data/research-v2/${code}.json`);
    assert.doesNotMatch(fixture, /13(?:03|14|19)-P[1-3]-\d+|"evidenceIds"|"sourceEvidenceIds"|"sourceSection"|"sourceCommitSha"|"ownerReviewStatus"|"governance"|"topicBoundary"|"topicSuggestions"|"formalTopicMutation"/i);
    const projection = research.getPreviewStockResearch(code);
    const sources = research.getOfficialSources(projection);
    assert.equal(sources.length, expected);
    for (const source of sources) {
      const url = new URL(source.url);
      assert.equal(url.protocol, "https:");
      assert.ok(hosts.includes(url.hostname), url.hostname);
      assert.equal(url.username || url.password, "");
    }
  }
});
