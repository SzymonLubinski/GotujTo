const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/leafletAliases.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
const functions = {};
const v = new Proxy({}, {get: () => () => ({})});
new Function("require", "exports", code)(name => {
  if (name === "./_generated/server") return {mutation: value => value, query: value => value, internalQuery: value => value};
  if (name === "convex/values") return {v};
  if (name === "./lib/requireAdmin") return {requireAdmin: secret => {if (secret !== "admin") throw new Error("denied");}};
  if (name === "./lib/leafletProductMatch") return {normalizeLeafletProductName: name => name.trim().replace(/\s+/g, " ").toLocaleLowerCase("pl-PL")};
  throw new Error("Unexpected module: " + name);
}, functions);

test("uczenie zapisuje potwierdzenia, ale nie nadpisuje konfliktów", async () => {
  const rows = new Map([["mleko", {productId: "old"}]]);
  const ctx = {db: {
    get: async id => id === "missing" ? null : {_id: id},
    query: () => ({withIndex: (_name, callback) => {let key; callback({eq: (_field, value) => {key = value;}}); return {unique: async () => rows.get(key) ?? null};}}),
    insert: async (_table, value) => {rows.set(value.normalizedName, value);},
  }};
  const corrections = [
    {sourceName: " Pomarańcze ", productId: "orange"},
    {sourceName: "POMARAŃCZE", productId: "orange"},
    {sourceName: "Mleko", productId: "new"},
    {sourceName: "Jogurt sojowy", productId: "a"},
    {sourceName: " JOGURT SOJOWY ", productId: "b"},
    {sourceName: "Nieistniejący", productId: "missing"},
  ];
  await assert.rejects(() => functions.rememberConfirmed.handler(ctx, {adminSecret: "wrong", corrections}), /denied/);
  const result = await functions.rememberConfirmed.handler(ctx, {adminSecret: "admin", corrections});
  assert.equal(result.saved, 1);
  assert.deepEqual(result.conflicts, ["Mleko", "Jogurt sojowy"]);
  assert.equal(rows.get("mleko").productId, "old");
  assert.equal(rows.get("pomarańcze").productId, "orange");
  assert.equal(rows.has("nieistniejący"), false);
  assert.equal(rows.has("jogurt sojowy"), false);
});

test("uczenie następuje dopiero po udanym zapisie i tylko dla jawnej korekty", async () => {
  const allActions = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
  const snippet = allActions.slice(allActions.indexOf("export async function addDealsAction"), allActions.indexOf("export async function listPromotionGroupsAction"));
  const compiled = ts.transpileModule(snippet, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  const requests = [];
  let fail = false;
  const fetchMutation = async (target, input) => {
    requests.push({target, input});
    if (target === "create") {
      if (fail) throw new Error("failed");
      return {inserted: 1, skipped: 1, insertedIndices: [0]};
    }
    if (target === "remember") return {saved: 1, conflicts: ["Konflikt"]};
    if (target === "feedback") return {saved: 1, duplicate: 0};
    throw new Error("Nieoczekiwana mutacja");
  };
  new Function("exports", "requireAdminRequest", "dealsFormSchema", "dealDateRange", "fetchMutation", "api", "getAdminSecret", compiled)(
    exports, async () => {}, {safeParse: value => ({success: true, data: value})}, () => ({startsAt: 1, endsAt: 2}), fetchMutation,
    {deals: {createDeals: "create"}, leafletAliases: {rememberConfirmed: "remember"}, leafletFeedback: {recordCorrections: "feedback"}}, () => "test-admin",
  );
  const values = {deals: [{productId: "a"}, {productId: "b"}, {productId: "c"}]};
  const metadata = [{sourceName: "Oferta A"}, {sourceName: "Oferta B", correctedProductId: "b"}, {sourceName: "Oferta C", correctedProductId: "other"}];
  const result = await exports.addDealsAction(values, metadata);
  assert.equal(result.success, true);
  assert.equal(requests[0].input.deals[0].sourceProductName, "Oferta A");
  assert.deepEqual(requests[1].input.corrections, [{sourceName: "Oferta B", productId: "b"}]);
  assert.equal(requests[2].target, "feedback");
  assert.equal(requests[2].input.corrections[0].kind, "korekta_produktu");
  assert.match(requests[2].input.corrections[0].detail, /istniejąca oferta bez zmian/);
  assert.deepEqual(result.learningConflicts, ["Konflikt"]);
  requests.length = 0;
  fail = true;
  const originalError = console.error;
  console.error = () => {};
  try { assert.equal((await exports.addDealsAction(values, metadata)).success, false); }
  finally { console.error = originalError; }
  assert.equal(requests.length, 1);
});

test("rejestruje nazwę wybranego produktu i tylko zapisaną zmianę dat", async () => {
  const allActions = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
  const snippet = allActions.slice(allActions.indexOf("export async function addDealsAction"), allActions.indexOf("export async function listPromotionGroupsAction"));
  const compiled = ts.transpileModule(snippet, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const actions = {};
  const requests = [];
  let feedbackFails = false;
  const fetchMutation = async (target, input) => {
    requests.push({target, input});
    if (target === "create") return {inserted: 1, skipped: 1, insertedIndices: [0]};
    if (target === "remember") return {saved: 2, conflicts: []};
    if (feedbackFails) throw new Error("feedback failure");
    return {saved: input.corrections.length};
  };
  new Function("exports", "requireAdminRequest", "dealsFormSchema", "dealDateRange", "fetchMutation", "api", "getAdminSecret", compiled)(
    actions, async () => {}, {safeParse: value => ({success: true, data: value})}, () => ({startsAt: 1, endsAt: 2}), fetchMutation,
    {deals: {createDeals: "create"}, leafletAliases: {rememberConfirmed: "remember"}, leafletFeedback: {recordCorrections: "feedback"}}, () => "test-admin",
  );
  const values = {deals: [
    {productId: "a", store: "Lidl", startsAt: "2026-12-10T00:00", endsAt: "2026-12-17T00:00"},
    {productId: "b", store: "Lidl", startsAt: "2026-12-10T00:00", endsAt: "2026-12-17T00:00"},
  ]};
  const metadata = [
    {sourceName: "Oferta A", correctedProductId: "a", correctedProductName: "pomarańcza", originalStartsAt: "2026-12-10", originalEndsAt: "2026-12-16"},
    {sourceName: "Oferta B", correctedProductId: "b", correctedProductName: "mleko", originalStartsAt: "2026-12-10", originalEndsAt: "2026-12-16"},
  ];
  assert.equal((await actions.addDealsAction(values, metadata)).success, true);
  const feedback = requests.find(request => request.target === "feedback").input.corrections;
  assert.equal(feedback.filter(item => item.kind === "korekta_daty").length, 1);
  assert.match(feedback.find(item => item.sourceName === "Oferta A" && item.kind === "korekta_produktu").detail, /pomarańcza/);
  assert.match(feedback.find(item => item.sourceName === "Oferta B").detail, /istniejąca oferta bez zmian/);
  feedbackFails = true;
  const response = await actions.addDealsAction(values, metadata);
  assert.equal(response.success, true);
  assert.equal(response.feedbackError, true);
});

test("błąd rejestru nie cofa ani nie ukrywa udanego ignorowania", async () => {
  const allActions = fs.readFileSync(path.join(__dirname, "../app/actions.ts"), "utf8");
  const snippet = allActions.slice(allActions.indexOf("export async function ignoreLeafletProductAction"), allActions.indexOf("export async function leafletFeedbackSummaryAction"));
  const compiled = ts.transpileModule(snippet, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const actions = {};
  new Function("exports", "requireAdminRequest", "fetchMutation", "api", "getAdminSecret", compiled)(
    actions, async () => {}, async target => {if (target === "ignore") return {sourceName: "Karma", normalizedName: "karma"}; throw new Error("feedback failure");},
    {leafletIgnored: {ignore: "ignore"}, leafletFeedback: {recordCorrections: "feedback"}}, () => "test-admin",
  );
  assert.deepEqual(await actions.ignoreLeafletProductAction("Karma", "Lidl"), {sourceName: "Karma", normalizedName: "karma", feedbackError: true});
});
