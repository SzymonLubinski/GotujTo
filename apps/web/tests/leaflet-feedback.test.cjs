const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../../../packages/convex/leafletFeedback.ts"), "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const exportsObject = {};
const v = new Proxy({}, {get: () => () => ({})});
new Function("require", "exports", code)(name => {
  if (name === "./_generated/server") return {mutation: value => value, query: value => value};
  if (name === "convex/values") return {v};
  if (name === "./lib/requireAdmin") return {requireAdmin: secret => {if (secret !== "admin") throw new Error("denied");}};
  throw new Error("Unexpected import: " + name);
}, exportsObject);

function context() {
  const rows = [];
  return {rows, db: {
    insert: async (_table, data) => {rows.push(data); return "id";},
    query: () => ({withIndex: (_index, callback) => {
      let key, value;
      if (callback) callback({eq: (k, v) => {key = k; value = v;}});
      const selected = () => rows.filter(row => !key || row[key] === value);
      return {first: async () => selected()[0] ?? null, order: () => ({take: async limit => [...selected()].reverse().slice(0, limit)})};
    }}),
  }};
}

test("uwagi AI zapisują się raz dla ukończonego zadania", async () => {
  const ctx = context();
  const data = {jobId: "job", store: "Lidl", observations: [{kind: "data", detail: "Nieczytelna data", page: 11}]};
  await exportsObject.writeAiObservations(ctx, data);
  await exportsObject.writeAiObservations(ctx, data);
  assert.equal(ctx.rows.length, 1);
  assert.equal(ctx.rows[0].page, 11);
  assert.equal(ctx.rows[0].source, "ai");
});

test("uwagi użytkownika wymagają uprawnień, a eventId zapobiega powtórkom", async () => {
  const ctx = context();
  const args = {adminSecret: "admin", eventId: "submit-1", corrections: [{kind: "korekta_produktu", detail: "Poprawiono dopasowanie", sourceName: "Mleko", store: "Lidl"}]};
  await assert.rejects(() => exportsObject.recordCorrections.handler(ctx, {...args, adminSecret: "wrong"}), /denied/);
  assert.deepEqual(await exportsObject.recordCorrections.handler(ctx, args), {saved: 1, duplicate: false});
  assert.deepEqual(await exportsObject.recordCorrections.handler(ctx, args), {saved: 0, duplicate: true});
  await exportsObject.recordCorrections.handler(ctx, {...args, eventId: "submit-2"});
  await exportsObject.writeAiObservations(ctx, {jobId: "job", observations: [{kind: "data", detail: "Brak daty"}]});
  const result = await exportsObject.summary.handler(ctx, {adminSecret: "admin"});
  assert.equal(result.user[0].count, 2);
  assert.equal(result.user[0].label, "Mleko");
  assert.equal(result.ai[0].count, 1);
  assert.equal(result.scanned, 3);
  assert.equal(result.recent.length, 3);
  await assert.rejects(() => exportsObject.summary.handler(ctx, {adminSecret: "wrong"}), /denied/);
});
