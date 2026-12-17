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
const identity = x => x;
const server = {query: identity, mutation: identity, internalMutation: identity, internalQuery: identity, action: identity, internalAction: identity};
const v = new Proxy({}, {get: () => () => ({})});
const stable = {stores: ["Lidl", "Biedronka"], customaryUnits: [], metricUnits: [], dietTypes: [], mealTypes: [], occasions: []};
const expansion = load("lib/expandPromotionRelations.ts", {});
const groupExpansion = load("lib/expandGroupDeals.ts", {});
const productMatch = load("lib/leafletProductMatch.ts", {});
const common = {"./_generated/server": server, "convex/values": {v, ConvexError: Error}, "../shared/data/stableData": stable,
  "./lib/requireAdmin": {requireAdmin: value => { if (value !== "admin") throw new Error("denied"); }},
  "./lib/expandPromotionRelations": expansion, "./lib/expandGroupDeals": groupExpansion, "./lib/leafletProductMatch": productMatch, "./_generated/api": {internal: {deals: {deleteExpired: "delete"}}}};

function makeDb({products = [], deals = [], relations = [], ingredients = [], recipes = [], promotionGroupDeals = [], promotionGroups = []} = {}) {
  const tables = {products, deals, promotionProductRelations: relations, ingredients, recipes, promotionGroupDeals, promotionGroups};
  return {
    tables,
    get: async id => Object.values(tables).flat().find(item => item._id === id) ?? null,
    insert: async (table, doc) => { const id = `rule-${tables[table].length}`; tables[table].push({_id: id, ...doc}); return id; },
    delete: async id => { const index = relations.findIndex(item => item._id === id); if (index >= 0) relations.splice(index, 1); },
    query(table) {
      const equals = {}; const greater = {};
      return {
        withIndex(_, callback) {
          if (callback) callback({eq(key, value) { equals[key] = value; return this; }, gt(key, value) { greater[key] = value; return this; }, gte(key, value) { greater[key] = value - 1; return this; }});
          return this;
        },
        filter() { return this; },
        async collect() { return tables[table].filter(item => Object.entries(equals).every(([key, value]) => item[key] === value) && Object.entries(greater).every(([key, value]) => item[key] > value)); },
        async first() { return (await this.collect())[0] ?? null; },
      };
    },
  };
}

test("przepis i szczegóły widzą sklep promocji powiązanego produktu bez tworzenia nowych wpisów", async () => {
  const now = Date.now();
  const products = [{_id: "rapeseed", name: "olej rzepakowy"}, {_id: "olive", name: "oliwa z oliwek"}, {_id: "vegetable", name: "olej roślinny"}, {_id: "salt", name: "sól"}];
  const deals = [{_id: "deal-1", productId: "rapeseed", store: "Lidl", startsAt: now - 1000, endsAt: now + 100000},
    {_id: "deal-2", productId: "olive", store: "Biedronka", startsAt: now - 1000, endsAt: now + 100000}];
  const relations = [{sourceProductId: "rapeseed", targetProductId: "vegetable"}, {sourceProductId: "olive", targetProductId: "vegetable"}];
  const ingredients = [{recipeId: "recipe", productId: "vegetable", substitutionGroup: 1, groupLevel: 0, requiredIngredientGroups: 2},
    {recipeId: "recipe", productId: "salt", substitutionGroup: 2, groupLevel: 0, requiredIngredientGroups: 2}];
  const db = makeDb({products, deals, relations, ingredients, recipes: [{_id: "recipe", images: []}]});
  const {getDealsByStore} = load("deals.ts", common);
  const displayedDeals = await getDealsByStore.handler({db}, {stores: ["Lidl", "Biedronka"]});
  assert.deepEqual(new Set(displayedDeals.filter(item => item.productId === "vegetable").map(item => item.store)), new Set(["Lidl", "Biedronka"]));
  const counts = load("lib/dealIngredientCounts.ts", {});
  const {getRecipesByDeals} = load("recipes.ts", {...common, "convex/server": {paginationOptsValidator: {}}, "convex-helpers/server/filter": {filter: () => {}}, "./lib/dealIngredientCounts": counts});
  const [result] = await getRecipesByDeals.handler({db, storage: {getUrl: async () => null}}, {stores: ["Lidl", "Biedronka"], asOf: now});
  assert.equal(result.dealIngredientCount, 1);
  assert.equal(result.requiredGroups, 1);
  assert.deepEqual(new Set(result.dealStores), new Set(["Lidl", "Biedronka"]));
  assert.deepEqual(result.dealProductIds, ["vegetable"]);
  assert.equal(deals.length, 2);
});

test("powiązania są kierunkowe, jednokrotne i nie przenoszą ceny", async () => {
  const db = makeDb({relations: [{sourceProductId: "rapeseed", targetProductId: "vegetable"}, {sourceProductId: "rapeseed", targetProductId: "vegetable"}, {sourceProductId: "vegetable", targetProductId: "other"}]});
  const direct = {_id: "deal", productId: "rapeseed", store: "Lidl", dealPrice: 3, regularPrice: 5, startsAt: 1, endsAt: 2};
  const expanded = await expansion.expandPromotionRelations({db}, [direct]);
  assert.deepEqual(expanded.map(item => item.productId), ["rapeseed", "vegetable"]);
  assert.equal(expanded[1].dealPrice, undefined);
  assert.equal(expanded[1].regularPrice, undefined);
  assert.equal(expanded[1].store, "Lidl");
  assert.equal(expanded[1].endsAt, 2);
  const reverse = await expansion.expandPromotionRelations({db}, [{...direct, productId: "vegetable"}]);
  assert.deepEqual(reverse.map(item => item.productId), ["vegetable", "other"]);
});

test("przeterminowana i przyszła oferta nie stają się aktywną promocją powiązanego produktu", async () => {
  const now = Date.now();
  const deals = [{_id: "expired", productId: "rapeseed", store: "Lidl", startsAt: now - 10000, endsAt: now - 5000},
    {_id: "future", productId: "rapeseed", store: "Lidl", startsAt: now + 5000, endsAt: now + 10000}];
  const relations = [{sourceProductId: "rapeseed", targetProductId: "vegetable"}];
  const db = makeDb({deals, relations});
  const {getDealsByStore} = load("deals.ts", common);
  assert.deepEqual(await getDealsByStore.handler({db}, {stores: ["Lidl"]}), []);
});

test("jedna promocja grupowa obejmuje produkty, sklepy i warunki bez podwójnego liczenia zamienników", async () => {
  const now = Date.now();
  const products = [{_id: "rice", name: "ryż biały"}, {_id: "basmati", name: "ryż basmati"}, {_id: "salt", name: "sól"}];
  const promotionGroups = [{_id: "rice-group", name: "ryże", productIds: ["rice", "basmati"]}];
  const promotionGroupDeals = [{_id: "group-deal", groupId: "rice-group", store: "Lidl", startsAt: now - 1000, endsAt: now + 100000, promotionDescription: "Druga sztuka -40%"}];
  const ingredients = [
    {recipeId: "recipe", productId: "rice", substitutionGroup: 1, groupLevel: 0, requiredIngredientGroups: 2},
    {recipeId: "recipe", productId: "basmati", substitutionGroup: 1, groupLevel: 1, requiredIngredientGroups: 2},
    {recipeId: "recipe", productId: "salt", substitutionGroup: 2, groupLevel: 0, requiredIngredientGroups: 2},
  ];
  const db = makeDb({products, promotionGroups, promotionGroupDeals, ingredients, recipes: [{_id: "recipe", images: []}]});
  const {getDealsByStore} = load("deals.ts", common);
  const matches = await getDealsByStore.handler({db}, {stores: ["Lidl"]});
  assert.deepEqual(new Set(matches.map(item => item.productId)), new Set(["rice", "basmati"]));
  assert.ok(matches.every(item => item.store === "Lidl" && item.promotionDescription === "Druga sztuka -40%"));
  const counts = load("lib/dealIngredientCounts.ts", {});
  const {getRecipesByDeals} = load("recipes.ts", {...common, "convex/server": {paginationOptsValidator: {}}, "convex-helpers/server/filter": {filter: () => {}}, "./lib/dealIngredientCounts": counts});
  const [result] = await getRecipesByDeals.handler({db, storage: {getUrl: async () => null}}, {stores: ["Lidl"], asOf: now});
  assert.equal(result.dealIngredientCount, 1);
  assert.equal(result.requiredGroups, 1);
  assert.deepEqual(result.dealStores, ["Lidl"]);
  assert.equal(db.tables.promotionGroupDeals.length, 1);
});

test("utworzenie grup korzysta z produktów bieżącej bazy i nie nadpisuje istniejących grup", async () => {
  const {seedInitialGroups} = load("promotionGroups.ts", common);
  const products = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../packages/convex/products-catalog.json"), "utf8"));
  const db = makeDb({products});
  const first = await seedInitialGroups.handler({db}, {});
  assert.deepEqual(first, {ok: true, added: ["kasze", "ryże", "makarony"], existing: 0});
  const rice = db.tables.promotionGroups.find(group => group.name === "ryże");
  assert.ok(rice.productIds.includes(products.find(product => product.name === "ryż basmati")._id));
  assert.ok(!rice.productIds.includes(products.find(product => product.name === "mąka ryżowa")._id));
  assert.deepEqual(await seedInitialGroups.handler({db}, {}), {ok: true, added: [], existing: 3});
});

test("utworzenie grup nie zapisuje danych, gdy brakuje produktu", async () => {
  const {seedInitialGroups} = load("promotionGroups.ts", common);
  const db = makeDb({products: []});
  const result = await seedInitialGroups.handler({db}, {});
  assert.equal(result.ok, false);
  assert.ok(result.invalidProducts.some(product => product.name === "kasza gryczana"));
  assert.equal(db.tables.promotionGroups.length, 0);
});

test("zapisuje jedną promocję dla grupy i pomija duplikat", async () => {
  const {createDeals} = load("deals.ts", common);
  const db = makeDb({products: [{_id: "rice", name: "ryż biały"}], promotionGroups: [{_id: "group", name: "ryże", productIds: ["rice"]}]});
  const scheduled = [];
  const ctx = {db, scheduler: {runAt: async (...args) => scheduled.push(args)}};
  const groupDeal = {groupId: "group", store: "Lidl", startsAt: 1, endsAt: 2, promotionDescription: "Druga sztuka -40%"};
  assert.deepEqual(await createDeals.handler(ctx, {adminSecret: "admin", deals: [groupDeal, groupDeal]}), {inserted: 1, skipped: 1, insertedIndices: [0]});
  assert.equal(db.tables.promotionGroupDeals.length, 1);
  assert.equal(db.tables.promotionGroupDeals[0].promotionDescription, "Druga sztuka -40%");
  assert.equal(scheduled.length, 1);
  await assert.rejects(() => createDeals.handler(ctx, {adminSecret: "admin", deals: [{...groupDeal, productId: "rice"}]}));
  await assert.rejects(() => createDeals.handler(ctx, {adminSecret: "admin", deals: [{...groupDeal, groupId: "missing"}]}));
});

test("ta sama gazetka może zawierać dwie grupy i ich ponowny import nie tworzy duplikatów", async () => {
  const {createDeals} = load("deals.ts", common);
  const db = makeDb({products: [{_id: "rice"}], promotionGroups: [{_id: "rice-group", productIds: ["rice"]}, {_id: "pasta-group", productIds: ["rice"]}]});
  const ctx = {db, scheduler: {runAt: async () => {}}};
  const base = {sourceProductName: "Wszystkie ryże i makarony", store: "Lidl", startsAt: 1, endsAt: 2};
  assert.deepEqual(await createDeals.handler(ctx, {adminSecret: "admin", deals: [{...base, groupId: "rice-group"}, {...base, groupId: "pasta-group"}]}), {inserted: 2, skipped: 0, insertedIndices: [0, 1]});
  assert.deepEqual(await createDeals.handler(ctx, {adminSecret: "admin", deals: [{...base, groupId: "rice-group", promotionDescription: "inny opis"}, {...base, groupId: "pasta-group"}]}), {inserted: 0, skipped: 2, insertedIndices: []});
});

