const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib", file), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  new Function("require", "exports", code)(name => imports[name] ?? require(name), exports);
  return exports;
}
const match = load("leafletProductMatch.ts");
const categories = load("leafletCategoryMap.ts");
const {filterLeafletOffers} = load("leafletOfferFilter.ts", {"./leafletProductMatch": match, "./leafletCategoryMap": categories});
const offer = (productName, promotionDescription = null) => ({productName, promotionDescription});

test("mapa kategorii odrzuca wykluczenia niezależnie od nazwy i zachowuje składniki", () => {
  const {offers, counts} = filterLeafletOffers([
    {productName: "Nowy środek marki X", category: "czystosc"},
    {productName: "Napój marki Y", category: "napoje_wykluczone"},
    {productName: "Makaron", category: "skladnik"},
    {productName: "Nieznany produkt", category: "niepewne"},
  ]);
  assert.deepEqual(offers.map(item => item.productName), ["Makaron", "Nieznany produkt"]);
  assert.equal(counts.excluded, 2);
});

test("filtr rozpoznaje dodatkowe napoje i środki czystości, bez odrzucania składników", () => {
  const {offers} = filterLeafletOffers(["Pepsi", "Woda gazowana", "Kapsułki do prania", "Płyn do płukania", "Woda", "Ciasto na pierogi"].map(name => offer(name)));
  assert.deepEqual(offers.map(item => item.productName), ["Woda", "Ciasto na pierogi"]);
});

test("pomija powtórzenia, ale zachowuje oferty o różnych warunkach", () => {
  const {offers, counts} = filterLeafletOffers([
    offer("Banany, luzem", "z kartą"), offer("  BANANY luzem ", "z kartą"), offer("Banany luzem", "bez karty"),
    offer("Jabłka"), offer("Jabłka"),
  ]);
  assert.equal(offers.length, 3);
  assert.equal(counts.duplicates, 2);
});

test("zachowuje oferty bez cen, w tym Super cenę", () => {
  const {offers} = filterLeafletOffers([offer("Masło", "Super cena"), offer("Jaja"), offer("Mleko", "z aplikacją")]);
  assert.deepEqual(offers.map(item => item.productName), ["Masło", "Jaja", "Mleko"]);
});

test("pomija wskazane produkty, także z polskimi znakami i odmianą", () => {
  const names = ["Piwo jasne", "Wódka", "Jogurt naturalny", "Serek Danio", "Bułka pszenna", "Chleb żytni", "Pączki", "Makowiec", "Sernik", "Batonik", "Wafelki", "Chipsy", "Chrupki", "Herbata", "Kawa", "Cola", "Żel pod prysznic", "Płyn do mycia podłóg", "Zupka chińska", "Pizza"];
  const {offers, counts} = filterLeafletOffers(names.map(name => offer(name)));
  assert.equal(offers.length, 0);
  assert.equal(counts.excluded, names.length);
});

test("nie usuwa zwykłych składników ani słów zawierających nazwę wykluczonego produktu", () => {
  const names = ["Masło", "Śmietana", "Mleko", "Ser żółty", "Proszek do pieczenia", "Paczka ryżu", "Papryka słodka", "Ciasto francuskie"];
  assert.deepEqual(filterLeafletOffers(names.map(name => offer(name))).offers.map(item => item.productName), names);
});

test("pomija gotowe pierogi i krokiety, ale zachowuje ciasto na pierogi", () => {
  const {offers, counts} = filterLeafletOffers([offer("Pierogi ruskie"), offer("Krokiety z kapustą"), offer("Ciasto na pierogi")]);
  assert.deepEqual(offers.map(item => item.productName), ["Ciasto na pierogi"]);
  assert.equal(counts.excluded, 2);
});
