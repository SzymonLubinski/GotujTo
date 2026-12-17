const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function load(file, imports) {
  const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex", file), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
  const result = {};
  new Function("require", "exports", code)(name => {
    if (!(name in imports)) throw new Error("Nieoczekiwany import: " + name);
    return imports[name];
  }, result);
  return result;
}
const identity = value => value;
const server = {query: identity, mutation: identity, internalMutation: identity, internalQuery: identity, action: identity, internalAction: identity};
const v = new Proxy({}, {get: () => () => ({})});
const stable = {stores: ["Lidl", "Biedronka"], customaryUnits: [], metricUnits: [], dietTypes: [], mealTypes: [], occasions: []};
const expansion = load("lib/expandPromotionRelations.ts", {});
const groupExpansion = load("lib/expandGroupDeals.ts", {});
const productMatch = load("lib/leafletProductMatch.ts", {});
const common = {"./_generated/server": server, "convex/values": {v, ConvexError: Error}, "../shared/data/stableData": stable, "./lib/requireAdmin": {requireAdmin() {}}, "./lib/expandPromotionRelations": expansion, "./lib/expandGroupDeals": groupExpansion, "./lib/leafletProductMatch": productMatch, "./_generated/api": {internal: {deals: {deleteExpired: "delete"}}}};

test("woda, sól i pieprz nie są wliczane do liczby składników ani promocji", () => {
  const {countDealIngredients, isBasicSeasoning} = load("lib/dealIngredientCounts.ts", {});
  const ingredients = [
    {productId: "water", substitutionGroup: 1, groupLevel: 0},
    {productId: "salt", substitutionGroup: 2, groupLevel: 0},
    {productId: "rice", substitutionGroup: 3, groupLevel: 0},
  ];
  const names = new Map([["water", "woda"], ["salt", "sól"], ["rice", "ryż"]]);
  const result = countDealIngredients(ingredients, new Set(["water", "salt", "rice"]), names);
  assert.equal(result.requiredGroups, 1);
  assert.equal(result.matchedGroups, 1);
  assert.deepEqual([...result.matchedIds], ["rice"]);
  assert.equal(isBasicSeasoning("woda kokosowa"), false);
});

test("zapisuje promocję bez cen i pomija identyczny wpis", async () => {
  const {createDeals} = load("deals.ts", common);
  const saved = [];
  const ctx = {
    db: {
      get: async () => ({name: "mleko"}),
      query: () => ({withIndex: () => ({collect: async () => saved})}),
      insert: async (_, doc) => { saved.push(doc); return "deal"; },
    },
    scheduler: {runAt: async () => {}},
  };
  const deal = {productId: "milk", store: "Lidl", startsAt: 1, endsAt: 2};
  const response = await createDeals.handler(ctx, {adminSecret: "test", deals: [deal, deal]});
  assert.deepEqual(response, {inserted: 1, skipped: 1, insertedIndices: [0]});
  assert.equal("dealPrice" in saved[0], false);
  assert.equal("regularPrice" in saved[0], false);
});

test("ponowny import pomija tę samą ofertę źródłową, lecz zachowuje inne marki i daty", async () => {
  const {createDeals} = load("deals.ts", common);
  const saved = [];
  const ctx = {db: {get: async () => ({}), query: () => ({withIndex: () => ({collect: async () => saved})}), insert: async (_, doc) => { saved.push(doc); return "deal"; }}, scheduler: {runAt: async () => {}}};
  const base = {productId: "margarine", store: "Lidl", startsAt: 1, endsAt: 2};
  const first = await createDeals.handler(ctx, {adminSecret: "test", deals: [
    {...base, sourceProductName: "Margaryna Palma", promotionDescription: "z kartą"},
    {...base, sourceProductName: "Margaryna inna", promotionDescription: "z kartą"},
  ]});
  assert.deepEqual(first, {inserted: 2, skipped: 0, insertedIndices: [0, 1]});
  const again = await createDeals.handler(ctx, {adminSecret: "test", deals: [
    {...base, productId: "other", sourceProductName: "MARGARYNA, Palma", promotionDescription: "Super cena"},
    {...base, sourceProductName: "Margaryna Palma", endsAt: 3},
    {...base, sourceProductName: "Margaryna Palma", store: "Biedronka"},
  ]});
  assert.deepEqual(again, {inserted: 2, skipped: 1, insertedIndices: [1, 2]});
  assert.equal(saved.length, 4);
});

test("feed liczy grupy i pokazuje wszystkie sklepy pasujących zamienników", async () => {
  const countHelpers = load("lib/dealIngredientCounts.ts", {});
  const {getRecipesByDeals} = load("recipes.ts", {...common, "convex/server": {paginationOptsValidator: {}}, "convex-helpers/server/filter": {filter: () => {}}, "./lib/dealIngredientCounts": countHelpers});
  const documents = {
    milk: {_id: "milk", name: "mleko"}, alt: {_id: "alt", name: "napój owsiany"},
    salt: {_id: "salt", name: "sól"}, rice: {_id: "rice", name: "ryż"},
    recipe: {_id: "recipe", images: []},
  };
  const ingredients = [
    {recipeId: "recipe", productId: "milk", substitutionGroup: 1, groupLevel: 0, requiredIngredientGroups: 3},
    {recipeId: "recipe", productId: "alt", substitutionGroup: 1, groupLevel: 1, requiredIngredientGroups: 3},
    {recipeId: "recipe", productId: "salt", substitutionGroup: 2, groupLevel: 0, requiredIngredientGroups: 3},
    {recipeId: "recipe", productId: "rice", substitutionGroup: 3, groupLevel: 0, requiredIngredientGroups: 3},
  ];
  const deals = [
    {productId: "milk", store: "Lidl", startsAt: 1, endsAt: 200},
    {productId: "alt", store: "Biedronka", startsAt: 1, endsAt: 200},
    {productId: "salt", store: "Lidl", startsAt: 1, endsAt: 200},
  ];
  const db = {
    get: async id => documents[id] ?? null,
    query(table) {
      let conditions = {};
      const builder = {
        withIndex(_, callback) {
          const index = {eq(key, value) {conditions[key] = value; return this;}, gt() {return this;}, gte() {return this;}};
          callback(index); return this;
        },
        filter() { return this; },
        async collect() {
          const source = table === "deals" ? deals : table === "promotionProductRelations" || table === "promotionGroupDeals" ? [] : ingredients;
          return source.filter(item => Object.entries(conditions).every(([key, value]) => item[key] === value));
        },
      };
      return builder;
    },
  };
  const [item] = await getRecipesByDeals.handler({db, storage: {getUrl: async () => null}}, {stores: ["Lidl", "Biedronka"], asOf: 100});
  assert.equal(item.dealIngredientCount, 1);
  assert.equal(item.requiredGroups, 2);
  assert.deepEqual(new Set(item.dealStores), new Set(["Lidl", "Biedronka"]));
  assert.deepEqual(new Set(item.dealProductIds), new Set(["milk", "alt"]));
  assert.equal("thrift" in item, false);
});
