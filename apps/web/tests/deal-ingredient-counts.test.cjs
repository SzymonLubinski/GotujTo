const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/dealIngredientCounts.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const result = {};
new Function("exports", code)(result);
const {countDealIngredients, isBasicSeasoning} = result;

test("pomija sól i pieprz w obu liczbach oraz liczy zamienniki raz", () => {
  const ingredients = [
    {productId: "salt", substitutionGroup: 1, groupLevel: 0},
    {productId: "pepper", substitutionGroup: 2, groupLevel: 0},
    {productId: "milk", substitutionGroup: 3, groupLevel: 0},
    {productId: "milkAlt", substitutionGroup: 3, groupLevel: 1},
    {productId: "rice", substitutionGroup: 4, groupLevel: 0},
  ];
  const names = new Map([["salt", "sól morska"], ["pepper", "czarny pieprz"], ["milk", "mleko"], ["milkAlt", "napój owsiany"], ["rice", "ryż"]]);
  const counts = countDealIngredients(ingredients, new Set(["salt", "pepper", "milk", "milkAlt"]), names);
  assert.equal(counts.requiredGroups, 2);
  assert.equal(counts.matchedGroups, 1);
  assert.deepEqual([...counts.matchedIds], ["milk", "milkAlt"]);
});

test("sól jako zamiennik nie zalicza pozostałego składnika w promocji", () => {
  const ingredients = [{productId: "herbs", substitutionGroup: 1, groupLevel: 0}, {productId: "salt", substitutionGroup: 1, groupLevel: 1}];
  const counts = countDealIngredients(ingredients, new Set(["salt"]), new Map([["salt", "sól"], ["herbs", "zioła"]]));
  assert.equal(counts.requiredGroups, 1);
  assert.equal(counts.matchedGroups, 0);
});

test("rozróżnia pieprz od chilli cayenne i pieprzu syczuańskiego", () => {
  assert.equal(isBasicSeasoning("ziarna czarnego pieprzu"), true);
  assert.equal(isBasicSeasoning("pieprz cayenne"), false);
  assert.equal(isBasicSeasoning("pieprz syczuański"), false);
  assert.equal(isBasicSeasoning("fasola"), false);
});
