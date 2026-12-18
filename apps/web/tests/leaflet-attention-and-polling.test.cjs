const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(file) {
  const source = fs.readFileSync(path.join(__dirname, "../lib", file), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  const exported = {};
  new Function("exports", code)(exported);
  return exported;
}
const {getLeafletOfferAttention, hasAvailableLeafletMatch, reconcileLeafletSelection} = load("leafletOfferAttention.ts");
const {fetchLeafletJob} = load("leafletJobPolling.ts");
const valid = {matchedProductId: "id", matchSource: "catalog", startsAt: "2026-12-10", endsAt: "2026-12-16"};

test("AI bez konfliktu jest wybierane, a sprzeczności i nieprawidłowe daty wymagają uwagi", () => {
  const ai = {...valid, matchSource: "ai", matchConflict: false};
  assert.equal(hasAvailableLeafletMatch(ai), true);
  const conflict = {...ai, matchConflict: true};
  assert.equal(hasAvailableLeafletMatch(conflict), false);
  assert.match(getLeafletOfferAttention(conflict).join(" "), /AI/);
  assert.equal(hasAvailableLeafletMatch({...valid, matchSource: "ai"}), false);
  assert.equal(hasAvailableLeafletMatch({...valid, matchSource: "remembered"}), true);
  assert.equal(hasAvailableLeafletMatch({...ai, startsAt: null}), false);
  assert.equal(hasAvailableLeafletMatch({...ai, endsAt: "2026-12-09"}), false);
  assert.equal(hasAvailableLeafletMatch({...ai, category: "niepewne"}), false);
  assert.equal(hasAvailableLeafletMatch({...ai, matchUnavailable: true}), false);
});

test("niepewna kategoria wymaga uwagi i nie jest wybierana automatycznie", () => {
  const uncertain = {...valid, category: "niepewne"};
  assert.equal(hasAvailableLeafletMatch(uncertain), false);
  assert.ok(getLeafletOfferAttention(uncertain).length > 0);
});

test("oferta wymaga uwagi tylko dla brakującego produktu, dat lub zbyt długiego opisu", () => {
  assert.deepEqual(getLeafletOfferAttention({...valid, warnings: ["Daty przejęto z pierwszej strony gazetki"]}), []);
  assert.deepEqual(getLeafletOfferAttention({...valid, endsAt: "2026-12-10"}), []);
  assert.equal(getLeafletOfferAttention({...valid, matchedProductId: "  "}).length, 1);
  assert.equal(getLeafletOfferAttention({...valid, matchUnavailable: true}).length, 1);
  assert.equal(getLeafletOfferAttention({...valid, startsAt: null}).length, 1);
  assert.equal(getLeafletOfferAttention({...valid, endsAt: "2026-02-30"}).length, 1);
  assert.equal(getLeafletOfferAttention({...valid, endsAt: "2026-12-09"}).length, 1);
  assert.equal(getLeafletOfferAttention({...valid, promotionDescription: "a".repeat(281)}).length, 1);
});

test("dopasowana grupa jest wybierana automatycznie, lecz ograniczona do marki wymaga uwagi", () => {
  const group = {...valid, matchedProductId: null, matchedGroupId: "group", groupVerified: true};
  assert.equal(getLeafletOfferAttention(group).length, 0);
  assert.equal(hasAvailableLeafletMatch(group), true);
  assert.equal(hasAvailableLeafletMatch({...group, groupRestricted: true}), false);
  assert.ok(getLeafletOfferAttention({...group, groupRestricted: true}).length > 0);
  assert.equal(hasAvailableLeafletMatch({...group, groupVerified: false}), false);
});

test("odświeżenie dopasowań wybiera nowe produkty i zachowuje ręczne decyzje", () => {
  const before = [
    {...valid, matchedProductId: null},
    {...valid, matchedProductId: null},
    {...valid},
    {...valid},
  ];
  const after = [
    {...valid, matchedProductId: "a"},
    {...valid, matchedProductId: "b"},
    {...valid, matchedProductId: null},
    {...valid, matchedProductId: null},
  ];
  const selected = new Set([2, 3]);
  const manual = new Set([1, 3]);
  assert.deepEqual([...reconcileLeafletSelection(before, after, selected, manual)].sort(), [0, 3]);
  assert.deepEqual([...selected], [2, 3]);
});

test("przejściowy błąd pobierania statusu można ponowić bez utraty zadania", async () => {
  let calls = 0;
  const loadJob = async () => {
    if (++calls === 1) throw new Error("chwilowy błąd sieci");
    return {status: "processing"};
  };
  assert.deepEqual(await fetchLeafletJob(loadJob), {kind: "retry"});
  assert.deepEqual(await fetchLeafletJob(loadJob), {kind: "ready", job: {status: "processing"}});
  assert.deepEqual(await fetchLeafletJob(async () => null), {kind: "missing"});
  assert.deepEqual(await fetchLeafletJob(async () => ({status: "failed"})), {kind: "ready", job: {status: "failed"}});
});

test("lista zwija gotową ofertę i rozwija tę wymagającą uwagi", () => {
  const React = require("react");
  const {renderToStaticMarkup} = require("react-dom/server");
  const offers = [
    {...valid, page: 1, productName: "Mleko", matchedProductName: "mleko", promotionDescription: null, unit: null},
    {...valid, page: 2, productName: "Jabłka", matchedProductId: null, matchedProductName: null, promotionDescription: null, unit: null},
  ];
  const result = {version: 1, store: "Lidl", source: {name: "gazetka.pdf", pageCount: 2}, offers};
  let stateIndex = 0;
  const reactMock = {...React, useEffect() {}, useRef: value => ({current: value}), useState: initial => {
    const index = stateIndex++;
    return [index === 0 ? result : typeof initial === "function" ? initial() : initial, () => {}];
  }};
  const componentSource = fs.readFileSync(path.join(__dirname, "../components/web/deals-form/LeafletImport.tsx"), "utf8");
  const code = ts.transpileModule(componentSource, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
  const modules = {
    react: reactMock,
    "@/app/actions": {},
    "@gotujto/convex/lib/leafletProductMatch": {},
    "@gotujto/convex/lib/leafletLimits": {MAX_LEAFLET_BYTES: 45 * 1024 * 1024},
    "@gotujto/shared/data/stableData": {stores: ["Lidl"]},
    "@/components/ui/button": {Button: ({children, ...props}) => React.createElement("button", props, children)},
    "./LeafletMatchManager": {__esModule: true, default: () => null},
    "@/lib/leafletOfferAttention": load("leafletOfferAttention.ts"),
    "@/lib/leafletJobPolling": load("leafletJobPolling.ts"),
  };
  const exported = {};
  new Function("require", "exports", code)(name => name in modules ? modules[name] : require(name), exported);
  const html = renderToStaticMarkup(React.createElement(exported.default, {onImport() {}}));
  assert.match(html, /Wymaga uwagi: 1/);
  assert.match(html, /Zaznacz wymagające uwagi \(1\)/);
  assert.match(html, /id="leaflet-offer-0" hidden=""/);
  assert.match(html, /id="leaflet-offer-1" class=/);
});
