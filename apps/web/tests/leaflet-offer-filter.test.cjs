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
const {filterLeafletOffers} = load("leafletOfferFilter.ts", {"./leafletProductMatch": match});
const offer = (productName, dealPrice = 2, regularPrice = 3) => ({productName, dealPrice, regularPrice});

test("pomija powtórzenia tej samej nazwy i ceny, ale zachowuje inne ceny", () => {
  const {offers, counts} = filterLeafletOffers([
    offer("Banany, luzem", 3.99), offer("  BANANY luzem ", 3.99), offer("Banany luzem", 4.99),
    offer("Jabłka", null), offer("Jabłka", null),
  ]);
  assert.equal(offers.length, 4);
  assert.equal(counts.duplicates, 1);
});

test("pomija oferty bez poprawnej ceny regularnej", () => {
  const {offers, counts} = filterLeafletOffers([offer("Masło", 3, null), offer("Jaja", 5, 0), offer("Mleko", 2, 4)]);
  assert.deepEqual(offers.map(item => item.productName), ["Mleko"]);
  assert.equal(counts.missingRegularPrice, 2);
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
