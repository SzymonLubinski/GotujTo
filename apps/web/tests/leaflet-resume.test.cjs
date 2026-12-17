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
  "./_generated/api": {internal: {leafletGemini: {expireRetainedAnalysis: "expire", expireR2Upload: "expireUpload"}, leafletAnalyze: {analyze: "analyze", deleteR2File: "cleanup"}}},
  "convex/values": {v},
  "../shared/data/stableData": {stores: ["Lidl"]},
  "./lib/requireAdmin": {requireAdmin: value => { if (value !== "admin") throw new Error("denied"); }},
  "./leafletFeedback": {writeAiObservations: async (ctx, args) => {ctx.observations.push(args); if (ctx.failObservations) throw new Error("feedback failure");}},
};
const functions = {};
new Function("require", "exports", code)(name => {
  if (!(name in modules)) throw new Error("Unexpected import: " + name);
  return modules[name];
}, functions);

function makeContext(initial = {}) {
  const job = {status: "processing", store: "Lidl", storageId: "file", analysisStateJson: JSON.stringify({mode: "whole", pageCount: 10, offers: [{productName: "Mleko"}]}), ...initial};
  const scheduled = [];
  const deleted = [];
  const cancellations = [];
  return {
    job, scheduled, deleted, cancellations, observations: [],
    db: {get: async () => ({...job}), insert: async (table, entry) => { if (table === "leafletAnalysisJobs") Object.assign(job, entry); else cancellations.push(entry); return "job"; },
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

test("uwagi zapisują się tylko z aktualnym zakończonym checkpointem", async () => {
  const ctx = makeContext();
  const checkpoint = ctx.job.analysisStateJson;
  const aiObservations = [{kind: "data", detail: "Nieczytelna data", page: 2}];
  assert.equal(await functions.update.handler(ctx, {id: "job", status: "complete", expectedState: "stary", aiObservations}), false);
  assert.equal(ctx.observations.length, 0);
  assert.equal(await functions.update.handler(ctx, {id: "job", status: "complete", expectedState: checkpoint, aiObservations, resultJson: "{}"}), true);
  assert.equal(ctx.observations.length, 1);
  assert.equal(ctx.observations[0].observations[0].page, 2);
  assert.equal(await functions.update.handler(ctx, {id: "job", status: "complete", expectedState: checkpoint, aiObservations}), false);
  assert.equal(ctx.observations.length, 1);
});

test("błąd zapisu uwag zachowuje checkpoint, a anulowane zadanie nie zapisuje uwag", async () => {
  const ctx = makeContext();
  const checkpoint = ctx.job.analysisStateJson;
  ctx.failObservations = true;
  await assert.rejects(() => functions.update.handler(ctx, {id: "job", status: "complete", expectedState: checkpoint, aiObservations: [{kind: "inne", detail: "Uwaga"}]}), /feedback failure/);
  assert.equal(ctx.job.status, "processing");
  assert.equal(ctx.job.analysisStateJson, checkpoint);
  ctx.job.status = "cancelled";
  assert.equal(await functions.update.handler(ctx, {id: "job", status: "complete", expectedState: checkpoint, aiObservations: [{kind: "inne", detail: "Uwaga"}]}), false);
  assert.equal(ctx.observations.length, 1);
});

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

test("tryb płatny nie planuje kolejnych modeli i pozostaje płatny po wznowieniu", async () => {
  const ctx = makeContext({analysisMode: "paid"});
  assert.equal(await functions.scheduleNext.handler(ctx, {id: "job", modelIndex: 1}), false);
  assert.equal(ctx.scheduled.length, 0);
  ctx.job.status = "failed";
  ctx.job.resumeExpiresAt = Date.now() + 100000;
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: true});
  assert.equal(ctx.job.analysisMode, "paid");
  assert.deepEqual(ctx.scheduled[0].args, {id: "job", modelIndex: 0});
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

const r2Key = "leaflets/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pdf";
const r2File = {key: r2Key, readUrl: `https://example.r2.cloudflarestorage.com/${r2Key}`, deleteUrl: `https://example.r2.cloudflarestorage.com/${r2Key}`};

test("nowe zadanie R2 oczekuje na upload i uruchamia analizę tylko raz", async () => {
  const ctx = makeContext();
  const id = await functions.prepareR2.handler(ctx, {adminSecret: "admin", fileName: "gazetka.pdf", store: "Lidl", r2File});
  assert.equal(id, "job");
  assert.equal(ctx.job.status, "uploading");
  assert.deepEqual(ctx.scheduled.map(entry => entry.name), ["expireUpload", "cleanup"]);
  assert.equal(await functions.activateR2.handler(ctx, {adminSecret: "admin", id}), true);
  assert.equal(await functions.activateR2.handler(ctx, {adminSecret: "admin", id}), true);
  assert.equal(ctx.job.status, "queued");
  assert.equal(ctx.scheduled.filter(entry => entry.name === "analyze").length, 1);
});

test("wybór analizy płatnej zostaje zapisany przy tworzeniu zadania R2", async () => {
  const ctx = makeContext();
  await functions.prepareR2.handler(ctx, {adminSecret: "admin", fileName: "gazetka.pdf", store: "Lidl", r2File, analysisMode: "paid"});
  assert.equal(ctx.job.analysisMode, "paid");
});

test("stan publiczny nie ujawnia adresów dostępu do pliku R2", async () => {
  const ctx = makeContext({r2File});
  const visible = await functions.get.handler(ctx, {adminSecret: "admin", id: "job"});
  assert.equal(visible.r2File, undefined);
  assert.equal(visible.analysisStateJson, undefined);
});

test("wznowienie R2 wymaga świeżych adresów dla tego samego pliku", async () => {
  const ctx = makeContext({storageId: undefined, r2File, status: "failed", resumeExpiresAt: Date.now() + 100000});
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job"}), {ok: false, reason: "file_missing"});
  assert.deepEqual(await functions.resume.handler(ctx, {adminSecret: "admin", id: "job", r2File}), {ok: true});
  assert.equal(ctx.job.status, "processing");
  assert.equal(ctx.scheduled[0].name, "analyze");
});

test("przerwany upload R2 kończy się błędem i planuje usunięcie pliku", async () => {
  const ctx = makeContext({storageId: undefined, r2File, status: "uploading"});
  await functions.expireR2Upload.handler(ctx, {id: "job"});
  assert.equal(ctx.job.status, "failed");
  assert.equal(ctx.scheduled[0].name, "cleanup");
});

test("zatrzymanie przesyłania planuje odroczone czyszczenie R2", async () => {
  const ctx = makeContext({storageId: undefined, r2File, status: "uploading"});
  assert.deepEqual(await functions.cancel.handler(ctx, {adminSecret: "admin", id: "job"}), {status: "cancelled"});
  assert.equal(ctx.scheduled[0].name, "cleanup");
  assert.ok(ctx.scheduled[0].delay >= 10 * 60 * 1000);
});
