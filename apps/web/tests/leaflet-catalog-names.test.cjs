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

test("dopasowuje ryby do najdokładniejszej bezpiecznej pozycji z katalogu", () => {
  const index = exported.indexCatalogNames([
    {_id: "white", name: "filety z białej ryby"},
    {_id: "fillet", name: "filet rybny"},
    {_id: "cod", name: "dorsz"},
    {_id: "salmon", name: "łosoś"},
  ]);
  assert.equal(exported.catalogProductIdForOffer("Filet z halibuta", index), "white");
  assert.equal(exported.catalogProductIdForOffer("Filety z halibuta 500 g", index), "white");
  assert.equal(exported.catalogProductIdForOffer("Filet z dorsza", index), "cod");
  assert.equal(exported.catalogProductIdForOffer("Filet z łososia", index), "salmon");
  assert.equal(exported.catalogProductIdForOffer("Halibut", index), null);
  assert.equal(exported.catalogProductIdForOffer("Filet z halibuta wędzony", index), null);
  assert.equal(exported.catalogProductIdForOffer("Filet z dorsza w marynacie", index), null);
  assert.equal(exported.catalogProductIdForOffer("Filet z dorsza w panierce", index), null);
  assert.equal(exported.catalogProductIdForOffer("Filet z halibuta i dorsza", index), null);
  const genericOnly = exported.indexCatalogNames([{_id: "fillet", name: "filet rybny"}]);
  assert.equal(exported.catalogProductIdForOffer("Filet z halibuta", genericOnly), "fillet");
});

test("potwierdza filet z piersi kurczaka bez zgadywania wersji przetworzonych", () => {
  const index = exported.indexCatalogNames([{_id: "breast", name: "pierś z kurczaka"}]);
  assert.equal(exported.catalogProductIdForOffer("Filet z piersi kurczaka", index), "breast");
  assert.equal(exported.catalogProductIdForOffer("Filety z piersi z kurczaka", index), "breast");
  assert.equal(exported.catalogProductIdForOffer("Filet z piersi kurczaka w marynacie", index), null);
  assert.equal(exported.catalogProductIdForOffer("Filet z piersi indyka", index), null);
  const duplicate = exported.indexCatalogNames([{_id: "a", name: "pierś z kurczaka"}, {_id: "b", name: "pierś z kurczaka"}]);
  assert.equal(exported.catalogProductIdForOffer("Filet z piersi kurczaka", duplicate), null);
});

test("zapamiętane dopasowanie i jego usunięcie zachowują informację o konflikcie AI", () => {
  const offer = {productName: "Oferta", matchedProductId: "ai", matchedProductName: "Produkt AI", matchSource: "ai", matchConflict: true, aiMatchedProductId: "ai", aiMatchedProductName: "Produkt AI", aiMatchSource: "ai", aiMatchConflict: true};
  const [remembered] = exported.refreshLeafletOfferMatches([offer], [{normalizedName: "oferta", productId: "saved", productName: "Produkt zapisany"}]);
  assert.equal(remembered.matchSource, "remembered");
  assert.equal(remembered.matchConflict, false);
  const [restored] = exported.refreshLeafletOfferMatches([remembered], []);
  assert.equal(restored.matchSource, "ai");
  assert.equal(restored.matchConflict, true);
});

test("potwierdza tylko jawnie pełne grupy bez dodatkowych ograniczeń", () => {
  const groups = ["ryże", "makarony", "kasze"];
  assert.equal(exported.isUnrestrictedGroupOffer("Wszystkie ryże i makarony", "ryże", groups), true);
  assert.equal(exported.isUnrestrictedGroupOffer("Wszystkie ryże i makarony", "makarony", groups), true);
  assert.equal(exported.isUnrestrictedGroupOffer("Wszystkie makarony bezglutenowe", "makarony", groups), false);
  assert.equal(exported.isUnrestrictedGroupOffer("Wybrane makarony", "makarony", groups), false);
  assert.equal(exported.isUnrestrictedGroupOffer("Wszystkie makarony marki X", "makarony", groups), false);
});
