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
    {productName: "Nieznany artykuł domowy", category: "inne_wykluczone"},
    {productName: "Makaron", category: "skladnik"},
    {productName: "Nieznany produkt", category: "niepewne"},
  ]);
  assert.deepEqual(offers.map(item => item.productName), ["Makaron", "Nieznany produkt"]);
  assert.equal(counts.excluded, 3);
});

test("filtr rozpoznaje dodatkowe napoje i środki czystości, bez odrzucania składników", () => {
  const {offers} = filterLeafletOffers(["Pepsi", "Woda gazowana", "Kapsułki do prania", "Płyn do płukania", "Woda", "Ciasto na pierogi"].map(name => offer(name)));
  assert.deepEqual(offers.map(item => item.productName), ["Ciasto na pierogi"]);
});

test("pomija wszystkie rodzaje wód, również gdy AI uzna je za składnik", () => {
  const excluded = ["Woda", "Woda źródlana", "Woda mineralna niegazowana", "Woda gazowana", "Wody smakowe", "Promocja na wód źródlanych", "wodę mineralną"];
  const allowed = ["Rzeżucha wodna", "Mleko kokosowe", "Sok z cytryny"];
  const {offers, counts} = filterLeafletOffers([...excluded, ...allowed].map(productName => ({productName, category: "skladnik"})));
  assert.deepEqual(offers.map(item => item.productName), allowed);
  assert.equal(counts.excluded, excluded.length);
});

test("pomija soki do picia, karmy i artykuły niespożywcze", () => {
  const excluded = ["Sok pomarańczowy Tymbark", "Sok pomarańczowy Hortex", "Sok z pomarańczy", "Nektar owocowy", "Napój owocowy", "Karma dla kota", "Przysmak dla psa", "Karmnik dla zwierząt", "Krzesło", "Breloki", "Baterie"];
  const allowed = ["Pomarańcza", "Sok z cytryny", "Sok z limonki", "Cebula karmelizowana"];
  const {offers, counts} = filterLeafletOffers([...excluded, ...allowed].map(productName => ({productName, category: "skladnik"})));
  assert.deepEqual(offers.map(item => item.productName), allowed);
  assert.equal(counts.excluded, excluded.length);
});

test("pomija powtórzenia, ale zachowuje oferty o różnych warunkach", () => {
  const {offers, counts} = filterLeafletOffers([
    offer("Banany, luzem", "z kartą"), offer("  BANANY luzem ", "z kartą"), offer("Banany luzem", "bez karty"),
    offer("Jabłka"), offer("Jabłka"),
  ]);
  assert.equal(offers.length, 3);
  assert.equal(counts.duplicates, 2);
});

test("scala ten sam produkt i daty między stronami, zachowując różne warunki", () => {
  const date = {startsAt: "2026-12-10", endsAt: "2026-12-16"};
  const {offers, counts} = filterLeafletOffers([
    {...date, productName: "Margaryna Palma", promotionDescription: "z kartą", unit: "500 g", page: 1},
    {...date, productName: " MARGARYNA, Palma ", promotionDescription: "bez karty", unit: "400 g", page: 11},
    {...date, productName: "Margaryna Palma", promotionDescription: "Z KARTĄ", page: 22},
    {...date, productName: "Margaryna Palma", endsAt: "2026-12-17", page: 23},
    {...date, productName: "Margaryna inna", page: 23},
  ]);
  assert.equal(offers.length, 3);
  assert.equal(counts.duplicates, 2);
  assert.equal(offers[0].promotionDescription, "z kartą / bez karty");
  assert.equal(offers[0].page, 1);
});

test("scala dwie oferty Palma o tej samej nazwie i datach", () => {
  const date = {startsAt: "2026-12-10", endsAt: "2026-12-16"};
  const result = filterLeafletOffers([
    {...date, productName: "Palma", promotionDescription: "z kartą", page: 1},
    {...date, productName: "Palma", promotionDescription: "Super cena", page: 25},
  ]);
  assert.equal(result.offers.length, 1);
  assert.equal(result.counts.duplicates, 1);
});

test("nie łączy różnych warunków bez znanego zakresu dat ani różnych grup", () => {
  const date = {startsAt: "2026-12-10", endsAt: "2026-12-16"};
  const {offers, counts} = filterLeafletOffers([
    offer("Margaryna Palma", "z kartą"), offer("Margaryna Palma", "bez karty"),
    {...date, productName: "Wszystkie ryże i makarony", groupName: "ryże"},
    {...date, productName: "Wszystkie ryże i makarony", groupName: "makarony"},
  ]);
  assert.equal(offers.length, 4);
  assert.equal(counts.duplicates, 0);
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

test("pomija zestawy do potraw i gotowe mięso w marynacie", () => {
  const excluded = ["Włoszczyzna", "Włoszczyzna krojona", "Porcja rosołowa", "Zestaw na rosół", "Warzywa na zupę", "Mieszanka do bigosu", "Kurczak w marynacie", "Boczek marynowany", "Marynowana szynka do pieczenia", "Kurczak gotowy do pieczenia"];
  const allowed = ["Marchew", "Kurczak", "Boczek surowy", "Szynka wieprzowa", "Mieszanka warzywna", "Ciasto na pierogi"];
  const {offers, counts} = filterLeafletOffers([...excluded, ...allowed].map(productName => ({productName, category: "skladnik"})));
  assert.deepEqual(offers.map(item => item.productName), allowed);
  assert.equal(counts.excluded, excluded.length);
});
