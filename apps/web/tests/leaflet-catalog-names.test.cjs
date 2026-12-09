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
