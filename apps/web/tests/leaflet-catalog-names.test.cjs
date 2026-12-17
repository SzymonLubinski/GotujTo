const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletProductMatch.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const exported = {};
new Function("exports", code)(exported);

test("dopasowuje nazwy z polskimi znakami i odrzuca nazwy niejednoznaczne", () => {
  const index = exported.indexCatalogNames([
    {_id: "milk", name: "Śmietana"},
    {_id: "one", name: "Mąka"},
    {_id: "two", name: "mąka"},
  ]);
  assert.equal(exported.catalogProductIdForName("  ŚMIETANA  ", index), "milk");
  assert.equal(exported.catalogProductIdForName("Mąka", index), null);
  assert.equal(exported.catalogProductIdForName("Wymyślony produkt", index), null);
  assert.equal(exported.catalogProductIdForName(null, index), null);
});

test("dopasowuje liczbę mnogą i schab bez kości tylko do jednoznacznego produktu", () => {
  const index = exported.indexCatalogNames([
    {_id: "orange", name: "pomarańcza"},
    {_id: "pork", name: "schab wieprzowy"},
    {_id: "pasta", name: "makaron"},
    {_id: "milk", name: "mleko"},
  ]);
  assert.equal(exported.catalogProductIdForOffer("Pomarańcze", index), "orange");
  assert.equal(exported.catalogProductIdForOffer("Schab wieprzowy bez kości", index), "pork");
  assert.equal(exported.catalogProductIdForOffer("Makarony", index), "pasta");
  assert.equal(exported.catalogProductIdForOffer("Mleko bez laktozy", index), null);
  assert.equal(exported.catalogProductIdForOffer("Pomarańcze czerwone", index), null);
  const specific = exported.indexCatalogNames([
    {_id: "pork", name: "schab wieprzowy"},
    {_id: "boneless", name: "schab wieprzowy bez kości"},
  ]);
  assert.equal(exported.catalogProductIdForOffer("Schab wieprzowy bez kości", specific), "boneless");
  const ambiguous = exported.indexCatalogNames([{_id: "a", name: "pomidor"}, {_id: "b", name: "pomidora"}]);
  assert.equal(exported.catalogProductIdForOffer("Pomidory", ambiguous), null);
});
