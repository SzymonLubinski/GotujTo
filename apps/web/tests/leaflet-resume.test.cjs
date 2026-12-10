const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/leafletGemini.ts"), "utf8");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const identity = value => value;
const v = new Proxy({}, {get: () => () => ({})});
const modules = {
  "./_generated/server": {internalAction: identity, internalMutation: identity, internalQuery: identity, mutation: identity, query: identity},
  "./_generated/api": {internal: {leafletGemini: {expireRetainedAnalysis: "expire"}, leafletAnalyze: {analyze: "analyze"}}},
  "convex/values": {v},
  "../shared/data/stableData": {stores: ["Lidl"]},
  "./lib/requireAdmin": {requireAdmin: value => { if (value !== "admin") throw new Error("denied"); }},
};
const functions = {};
new Function("require", "exports", code)(name => {
  if (!(name in modules)) throw new Error("Unexpected import: " + name);
  return modules[name];
}, functions);

function makeContext(initial = {}) {
  const job = {status: "processing", storageId: "file", analysisStateJson: JSON.stringify({mode: "whole", pageCount: 10, offers: [{productName: "Mleko"}]}), ...initial};
  const scheduled = [];
  const deleted = [];
  const cancellations = [];
  return {
    job, scheduled, deleted, cancellations,
    db: {get: async () => ({...job}), insert: async (_, entry) => { cancellations.push(entry); },
      query: () => ({withIndex: () => ({first: async () => cancellations[0] ?? null})}),
      system: {get: async () => deleted.length ? null : {_id: "file"}}, patch: async (_, patch) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete job[key]; else job[key] = value;
      }
    }},
    scheduler: {
      runAt: async (time, name, args) => { scheduled.push({time, name, args}); },
      runAfter: async (delay, name, args) => { scheduled.push({delay, name, args}); },
    },
    storage: {delete: async id => { deleted.push(id); }},
  };
}

test("błąd zachowuje postęp i planuje sprzątanie po 24 godzinach", async () => {
  const ctx = makeContext();
  const before = Date.now();
  assert.equal(await functions.markFailed.handler(ctx, {id: "job", error: "błąd", progressJson: "{}", resumable: true}), true);
  assert.equal(ctx.job.status, "failed");
  assert.equal(JSON.parse(ctx.job.analysisStateJson).mode, "whole");
  assert.ok(ctx.job.resumeExpiresAt >= before + 86400000);
  assert.equal(ctx.scheduled[0].name, "expire");
  assert.equal(ctx.scheduled[0].args.resumeExpiresAt, ctx.job.resumeExpiresAt);
  const visible = await functions.get.handler(ctx, {adminSecret: "admin", id: "job"});
  assert.equal(visible.analysisStateJson, undefined);
  assert.equal(visible.resumeExpiresAt, ctx.job.resumeExpiresAt);
});

test("wznowienie jest idempotentne, a stare sprzątanie nie usuwa aktywnego zadania", async () => {
  const ctx = makeContext({status: "failed", resumeExpiresAt: Date.now() + 100000});
  const oldExpiry = ctx.job.resumeExpiresAt;
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.equal(ctx.scheduled.length, 1);
  assert.deepEqual(ctx.scheduled[0].args, {id: "job", modelIndex: 0});
  assert.equal(JSON.parse(ctx.job.analysisStateJson).mode, "whole");
  await functions.expireRetainedAnalysis.handler(ctx, {id: "job", resumeExpiresAt: oldExpiry});
  assert.deepEqual(ctx.deleted, []);
});

test("ponowienie usuwa dawny zapis partii i nie łączy go z nową analizą całego PDF", async () => {
  const ctx = makeContext({status: "failed", resumeExpiresAt: Date.now() + 100000,
    analysisStateJson: JSON.stringify({nextPage: 10, pageCount: 95, offers: [{productName: "Mleko"}]})});
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.equal(ctx.job.analysisStateJson, undefined);
  assert.deepEqual(ctx.scheduled[0].args, {id: "job", modelIndex: 0});
});

test("ponowienie zachowuje nowy zapis ukończonej części", async () => {
  const checkpoint = JSON.stringify({mode: "batched-v1", nextPage: 10, pageCount: 95, offers: [{productName: "Mleko"}]});
  const ctx = makeContext({status: "failed", resumeExpiresAt: Date.now() + 100000, analysisStateJson: checkpoint});
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.equal(ctx.job.analysisStateJson, checkpoint);
});

test("zapis części i planowanie następnej wymagają aktywnego zadania", async () => {
  const ctx = makeContext();
  const args = {id: "job", expectedState: ctx.job.analysisStateJson, analysisStateJson: "checkpoint", progressJson: "progress"};
  assert.equal(await functions.saveBatchAndSchedule.handler(ctx, args), true);
  assert.equal(ctx.job.analysisStateJson, "checkpoint");
  assert.deepEqual(ctx.scheduled[0].args, {id: "job", modelIndex: 0});
  assert.equal(await functions.saveBatchAndSchedule.handler(ctx, args), false);
  assert.equal(ctx.scheduled.length, 1);
  ctx.job.status = "cancelled";
  assert.equal(await functions.saveBatchAndSchedule.handler(ctx, {...args, analysisStateJson: "zmieniony"}), false);
  assert.equal(ctx.job.analysisStateJson, "checkpoint");
  assert.equal(ctx.scheduled.length, 1);
});

test("nie można zaplanować dawnego płatnego modelu", async () => {
  const ctx = makeContext();
  assert.equal(await functions.scheduleNext.handler(ctx, {id: "job", modelIndex: 3}), false);
  assert.equal(ctx.scheduled.length, 0);
});

test("sprzątanie usuwa tylko przeterminowany niezmieniony postęp", async () => {
  const expired = Date.now() - 1;
  const ctx = makeContext({status: "failed", resumeExpiresAt: expired});
  await functions.expireRetainedAnalysis.handler(ctx, {id: "job", resumeExpiresAt: expired - 10});
  assert.deepEqual(ctx.deleted, []);
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: false, reason: "expired"});
  await functions.expireRetainedAnalysis.handler(ctx, {id: "job", resumeExpiresAt: expired});
  assert.deepEqual(ctx.deleted, ["file"]);
  assert.equal(ctx.job.analysisStateJson, undefined);
  assert.equal(ctx.job.resumeExpiresAt, undefined);
});

test("odrzucenie usuwa zachowany PDF, ale nie usuwa aktywnego zadania", async () => {
  const ctx = makeContext({status: "failed", resumeExpiresAt: Date.now() + 100000});
  await assert.rejects(() => functions.discard.handler(ctx, {adminSecret: "wrong", id: "job"}), /denied/);
  assert.deepEqual(await functions.discard.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.deepEqual(ctx.deleted, ["file"]);
  assert.equal(ctx.job.analysisStateJson, undefined);
  ctx.job.status = "processing";
  assert.deepEqual(await functions.discard.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: false});
  assert.deepEqual(ctx.deleted, ["file"]);
});

test("brak PDF blokuje wznowienie, lecz umożliwia odrzucenie pozostałego postępu", async () => {
  const ctx = makeContext({status: "failed", resumeExpiresAt: Date.now() + 100000});
  ctx.db.system.get = async () => null;
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: false, reason: "file_missing"});
  assert.equal(ctx.job.status, "failed");
  assert.equal(ctx.scheduled.length, 0);
  assert.deepEqual(await functions.discard.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.equal(ctx.job.analysisStateJson, undefined);
});

test("zatrzymanie usuwa plik, blokuje aktualizację i planowanie dalszych partii", async () => {
  const ctx = makeContext();
  await assert.rejects(() => functions.cancel.handler(ctx, {adminSecret: "wrong", id: "job"}), /denied/);
  assert.deepEqual(await functions.cancel.handler(ctx, {adminSecret: "admin", id: "job"}), {status: "cancelled"});
  assert.equal(ctx.job.status, "cancelled");
  assert.equal(await functions.getStatus.handler(ctx, {id: "job"}), "cancelled");
  assert.equal(ctx.job.analysisStateJson, undefined);
  assert.deepEqual(ctx.deleted, ["file"]);
  assert.equal(await functions.update.handler(ctx, {id: "job", status: "processing", progressJson: "{}"}), false);
  assert.equal(await functions.scheduleNext.handler(ctx, {id: "job", modelIndex: 3}), false);
  assert.equal(ctx.scheduled.length, 0);
  assert.deepEqual(await functions.cancel.handler(ctx, {adminSecret: "admin", id: "job"}), {status: "cancelled"});
  assert.deepEqual(ctx.deleted, ["file"]);
});

test("zatrzymanie nie usuwa wyniku już zakończonej analizy", async () => {
  const ctx = makeContext({status: "complete", resultJson: "{}"});
  assert.deepEqual(await functions.cancel.handler(ctx, {adminSecret: "admin", id: "job"}), {status: "complete"});
  assert.equal(ctx.job.resultJson, "{}");
  assert.deepEqual(ctx.deleted, []);
});
