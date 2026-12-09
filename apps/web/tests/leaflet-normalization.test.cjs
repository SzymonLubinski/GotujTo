const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletNormalization.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
const exportsObject = {};
new Function("exports", code)(exportsObject);
const {normalizeLeafletOffers} = exportsObject;

test("oferta bez osobnego terminu dostaje daty całej gazetki", () => {
  const [offer] = normalizeLeafletOffers([{startsAt: null, endsAt: null, hasOwnDate: false}], "2026-12-01", "2026-12-07");
  assert.equal(offer.startsAt, "2026-12-01");
  assert.equal(offer.endsAt, "2026-12-07");
  assert.match(offer.warnings[0], /pierwszej strony/);
});

test("osobne i niepewne terminy nie są zastępowane zakresem gazetki", () => {
  const offers = normalizeLeafletOffers([
    {startsAt: "2026-12-03", endsAt: "2026-12-04", hasOwnDate: true},
    {startsAt: null, endsAt: null, hasOwnDate: true},
    {startsAt: "2026-12-03", endsAt: null, hasOwnDate: false},
  ], "2026-12-01", "2026-12-07");
  assert.deepEqual(offers.map(({startsAt, endsAt}) => [startsAt, endsAt]), [["2026-12-03", "2026-12-04"], [null, null], ["2026-12-03", null]]);
});

test("brak, niepoprawne lub odwrócone daty gazetki nie są dziedziczone", () => {
  for (const dates of [[null, "2026-12-07"], ["2026-02-30", "2026-03-07"], ["2026-12-08", "2026-12-01"]]) {
    const [offer] = normalizeLeafletOffers([{startsAt: null, endsAt: null, hasOwnDate: false}], ...dates);
    assert.equal(offer.startsAt, null);
    assert.equal(offer.endsAt, null);
  }
});

test("przelicza tylko ceny wyraźnie wskazane jako 100 g", () => {
  const [offer, packagePrice] = normalizeLeafletOffers([
    {dealPrice: 1.99, regularPrice: 2.45, dealPriceBasis: "100g", regularPriceBasis: "100g", promotionDescription: null},
    {dealPrice: 3.99, regularPrice: 6, dealPriceBasis: "other", regularPriceBasis: "kg", promotionDescription: null},
  ], null, null);
  assert.equal(offer.dealPrice, 19.9);
  assert.equal(offer.regularPrice, 24.5);
  assert.match(offer.promotionDescription, /ze 100 g na 1 kg/);
  assert.equal(packagePrice.dealPrice, 3.99);
  assert.equal(packagePrice.regularPrice, 6);
});

test("ostrzega gdy przeliczana cena może mieć inną jednostkę niż druga cena", () => {
  const [offer] = normalizeLeafletOffers([{dealPrice: 2, regularPrice: 5, dealPriceBasis: "100g", regularPriceBasis: "other"}], null, null);
  assert.equal(offer.dealPrice, 20);
  assert.equal(offer.regularPrice, 5);
  assert.match(offer.warnings[0], /różnych ilości/);
});
