const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const matchSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletProductMatch.ts"), "utf8");
const matchCode = ts.transpileModule(matchSource, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const productMatch = {};
new Function("exports", matchCode)(productMatch);
const categorySource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletCategoryMap.ts"), "utf8");
const categoryCode = ts.transpileModule(categorySource, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
const categories = {};
new Function("exports", categoryCode)(categories);

function loadAction(fetchMock, usePaidKey = false, filterOffers = offers => ({offers, counts: {excluded: 0, duplicates: 0}}), normalizeOffers = offers => offers, pageCount = 1, makeBatch, catalog = [{_id: "product", name: "produkt"}]) {
  const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/leafletAnalyze.ts"), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
  const identity = value => value;
  const v = new Proxy({}, {get: () => () => ({})});
  const functions = {internalAction: identity, internalMutation: identity, internalQuery: identity, mutation: identity, query: identity};
  const modules = {
    "./_generated/server": functions,
    "./_generated/api": {internal: {leafletAnalyze: {analyze: "next", deleteR2File: "deleteR2"}, leafletGemini: {getInternal: "job", getStatus: "status", scheduleNext: "schedule", saveBatchAndSchedule: "saveBatch", requestR2Cleanup: "cleanup", finishR2Cleanup: "cleaned", update: "update", markFailed: "failed", getCurrentProducts: "products"}, leafletIgnored: {getForNames: "ignored"}, leafletAliases: {getForNames: "aliases"}, promotionGroups: {listForAnalysis: "groups"}}},
    "convex/values": {v},
    "../shared/data/stableData": {stores: ["sklep"]},
    "./lib/requireAdmin": {requireAdmin() {}},
    "./lib/leafletDates": {leafletCalendar: () => [{date: "2026-12-09", weekday: "środa"}]},
    "./lib/leafletGeminiDiagnostics": {inspectGeminiResponse: async response => ({line: `HTTP ${response.status}`, modelVersion: null})},
    "./lib/leafletProductMatch": productMatch,
    "./lib/leafletCategoryMap": categories,
    "./lib/leafletOfferFilter": {filterLeafletOffers: filterOffers},
    "./lib/leafletNormalization": {normalizeLeafletOffers: normalizeOffers},
    "./lib/leafletPdf": {LEAFLET_BATCH_SIZE: 10, makeLeafletPdfBatch: makeBatch ?? (async (data, startPage) => ({data, startPage, pageCount, endPage: Math.min(startPage + 10, pageCount)}))},
    "./lib/leafletLimits": {MAX_LEAFLET_BYTES: 45 * 1024 * 1024},
    "./products-catalog.json": catalog,
  };
  const exports = {};
  new Function("require", "exports", "fetch", "process", code)(name => {
    if (!(name in modules)) throw new Error("Unexpected import: " + name);
    return modules[name];
  }, exports, fetchMock, {env: {GEMINI_API_KEY: "free-test", ...(usePaidKey ? {GEMINI_PAID_API_KEY: "paid-test"} : {})}});
  return Object.assign(exports.analyze.handler, {deleteR2File: exports.deleteR2File.handler});
}

function makeContext() {
  const updates = [];
  const queue = [];
  const cleanupRequests = [];
  const job = {status: "queued", storageId: "pdf", fileName: "gazetka.pdf", store: "sklep"};
  return {
    updates,
    queue,
    cleanupRequests,
    scheduler: {runAfter: async (_, name, args) => { assert.equal(name, "next"); queue.push(args); }},
    runQuery: async name => name === "job" ? {...job} : name === "status" ? job.status : [],
    runMutation: async (name, update) => {
      if (name === "cleanup" || name === "cleaned") { cleanupRequests.push({name, ...update}); return true; }
      if (name === "saveBatch") {
        if (job.status !== "processing" || job.analysisStateJson !== update.expectedState) return false;
        updates.push(update); Object.assign(job, {analysisStateJson: update.analysisStateJson, progressJson: update.progressJson});
        queue.push({id: "job", modelIndex: 0});
        return true;
      }
      if (name === "schedule") {
        if (job.status !== "processing") return false;
        queue.push(update);
        return true;
      }
      if (name === "failed") {
        const patch = {...update, status: "failed", ...(update.resumable ? {resumeExpiresAt: Date.now() + 86400000} : {analysisStateJson: undefined})};
        updates.push(patch); Object.assign(job, patch);
        return update.resumable;
      }
      if (job.status !== "processing" && job.status !== "queued") return false;
      if ("expectedState" in update && job.analysisStateJson !== (update.expectedState ?? undefined)) return false;
      updates.push(update); Object.assign(job, update);
      return true;
    },
    getJob: () => ({...job}),
    setJob: patch => Object.assign(job, patch),
    cancel: () => { job.status = "cancelled"; },
    resume: () => { job.status = "processing"; job.resumeExpiresAt = undefined; queue.push({id: "job", modelIndex: 0}); },
    storage: {
      get: async () => new Blob(["%PDF-test"], {type: "application/pdf"}),
      getUrl: async () => "https://example.test/gazetka.pdf",
      delete: async () => {},
    },
  };
}

async function runJob(handler, ctx) {
  await handler(ctx, {id: "job"});
  while (ctx.queue.length) await handler(ctx, ctx.queue.shift());
}

function mockFetch(openAiResponse, requests) {
  return async (url, options = {}) => {
    if (options.method === "DELETE") return new Response(null, {status: 204});
    if (url.includes("/upload/v1beta/files")) return new Response("{}", {status: 200, headers: {"x-goog-upload-url": "https://upload.googleapis.com/file"}});
    if (url === "https://upload.googleapis.com/file") return Response.json({file: {name: "files/test", uri: "https://example.test/file", state: "ACTIVE"}});
    if (url.includes(":generateContent")) { requests.push(url); return new Response(null, {status: 503}); }
    if (url === "https://api.openai.com/v1/responses") { requests.push(JSON.parse(options.body)); return Response.json(openAiResponse); }
    throw new Error("Unexpected request");
  };
}

function compactResult(pageCount, offers = []) {
  return {pageCount, leafletStartsAt: null, leafletEndsAt: null, offers: offers.map(offer => ({
    p: offer.page, n: offer.productName, m: offer.matchedProductName ?? null, k: offer.category ?? "skladnik", g: offer.groupNames ?? null, x: offer.groupRestricted ?? false,
    c: offer.promotionDescription ?? null, u: offer.unit ?? null,
    s: offer.startsAt ?? null, e: offer.endsAt ?? null, h: offer.hasOwnDate ?? false,
  }))};
}

test("zachowuje ograniczone uwagi między partiami i pomija błędne bez kolejnego wywołania", async () => {
  const fallback = mockFetch({}, []);
  let requests = 0;
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    requests++;
    const body = {...compactResult(10), observations: requests === 1
      ? [{k: "data", d: "Nieczytelna data", p: 2}, {k: "nieznany", d: "błąd", p: 1}, null]
      : [{k: "dopasowanie", d: "Trudny filet", p: 1}, {k: "inne", d: "x".repeat(250), p: 900}]};
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(body)}]}}]});
  }, false, undefined, undefined, 20);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "complete");
  assert.equal(requests, 2);
  const notes = ctx.updates.at(-1).aiObservations;
  assert.deepEqual(notes.slice(0, 2), [{kind: "data", detail: "Nieczytelna data", page: 2}, {kind: "dopasowanie", detail: "Trudny filet", page: 11}]);
  assert.equal(notes[2].detail.length, 200);
  assert.equal("page" in notes[2], false);
});

test("płatna analiza używa wyłącznie wybranego modelu i klucza we wszystkich partiach", async () => {
  const requests = [];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes(":generateContent")) {
      requests.push({url, key: options.headers["x-goog-api-key"], body: JSON.parse(options.body)});
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(10))}]}}]});
    }
    return fallback(url, options);
  }, true, undefined, undefined, 21);
  const ctx = makeContext();
  ctx.setJob({analysisMode: "paid"});
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "complete");
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.url.includes("/gemini-3.8-flash:generateContent")));
  assert.ok(requests.every(request => request.key === "paid-test"));
  assert.ok(requests.every(request => request.body.generationConfig.thinkingConfig.thinkingLevel === "LOW"));
  assert.equal(ctx.queue.length, 0);
});

test("błąd płatnego modelu nie uruchamia kolejnych płatnych ani darmowych modeli", async () => {
  const requests = [];
  const handler = loadAction(mockFetch({}, requests), true);
  const ctx = makeContext();
  ctx.setJob({analysisMode: "paid"});
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.equal(requests.length, 1);
  assert.match(requests[0], /gemini-3\.8-flash/);
  assert.equal(ctx.queue.length, 0);
});

test("brak klucza płatnego kończy analizę bez zapytania do Gemini", async () => {
  let requests = 0;
  const handler = loadAction(async () => { requests++; throw new Error("Nie powinno być zapytania"); });
  const ctx = makeContext();
  ctx.setJob({analysisMode: "paid"});
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.equal(requests, 0);
});

test("dopasowuje liczbę mnogą i schab bez kości nawet, gdy model nie poda nazwy katalogowej", async () => {
  const catalog = [{_id: "orange", name: "pomarańcza"}, {_id: "pork", name: "schab wieprzowy"}];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const offers = [{page: 1, productName: "Pomarańcze"}, {page: 1, productName: "Schab wieprzowy bez kości"}];
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, offers))}]}}]});
  }, false, undefined, undefined, 1, undefined, catalog);
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "products"
    ? catalog.filter(product => args.ids.includes(product._id)).map(product => ({id: product._id, name: product.name}))
    : originalQuery(name, args);
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "complete");
  const offers = JSON.parse(ctx.updates.at(-1).resultJson).offers;
  assert.deepEqual(offers.map(offer => offer.matchedProductId), ["orange", "pork"]);
  assert.ok(offers.every(offer => offer.matchSource === "catalog"));
});

test("dopasowuje filet z halibuta do białej ryby, gdy model nie poda dopasowania", async () => {
  const catalog = [{_id: "white", name: "filety z białej ryby"}, {_id: "fillet", name: "filet rybny"}];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const offers = [{page: 1, productName: "Filet z halibuta", matchedProductName: null}];
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, offers))}]}}]});
  }, false, undefined, undefined, 1, undefined, catalog);
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "products"
    ? catalog.filter(product => args.ids.includes(product._id)).map(product => ({id: product._id, name: product.name}))
    : originalQuery(name, args);
  await runJob(handler, ctx);
  const [offer] = JSON.parse(ctx.getJob().resultJson).offers;
  assert.equal(offer.matchedProductId, "white");
  assert.equal(offer.matchSource, "catalog");
});

test("oznacza propozycję AI jako sprawdzoną tylko przy zgodności z dopasowaniem katalogowym", async () => {
  const catalog = [{_id: "orange", name: "pomarańcza"}, {_id: "apple", name: "jabłko"}];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const offers = [
      {page: 1, productName: "Pomarańcze", matchedProductName: "pomarańcza"},
      {page: 1, productName: "Pomarańcze", matchedProductName: "jabłko"},
    ];
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, offers))}]}}]});
  }, false, undefined, undefined, 1, undefined, catalog);
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "products"
    ? catalog.filter(product => args.ids.includes(product._id)).map(product => ({id: product._id, name: product.name}))
    : originalQuery(name, args);
  await runJob(handler, ctx);
  const offers = JSON.parse(ctx.getJob().resultJson).offers;
  assert.equal(offers[0].matchSource, "catalog");
  assert.equal(offers[1].matchSource, "ai");
  assert.equal(offers[1].matchConflict, true);
});

test("dopuszcza propozycję AI, gdy brak niezależnego dopasowania, ale nie ma konfliktu", async () => {
  const catalog = [{_id: "margarine", name: "margaryna"}];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const offers = [{page: 1, productName: "Margaryna Palma", matchedProductName: "margaryna", startsAt: "2026-12-10", endsAt: "2026-12-16", hasOwnDate: true}];
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, offers))}]}}]});
  }, false, undefined, undefined, 1, undefined, catalog);
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "products"
    ? catalog.filter(product => args.ids.includes(product._id)).map(product => ({id: product._id, name: product.name}))
    : originalQuery(name, args);
  await runJob(handler, ctx);
  const [offer] = JSON.parse(ctx.getJob().resultJson).offers;
  assert.equal(offer.matchSource, "ai");
  assert.equal(offer.matchConflict, false);
  assert.equal(offer.matchedProductId, "margarine");
});

test("potwierdza propozycję AI dla filetu z piersi kurczaka", async () => {
  const catalog = [{_id: "breast", name: "pierś z kurczaka"}];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const offers = [{page: 1, productName: "Filet z piersi kurczaka", matchedProductName: "pierś z kurczaka", startsAt: "2026-12-10", endsAt: "2026-12-16", hasOwnDate: true}];
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, offers))}]}}]});
  }, false, undefined, undefined, 1, undefined, catalog);
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "products"
    ? catalog.filter(product => args.ids.includes(product._id)).map(product => ({id: product._id, name: product.name}))
    : originalQuery(name, args);
  await runJob(handler, ctx);
  const [offer] = JSON.parse(ctx.getJob().resultJson).offers;
  assert.equal(offer.matchedProductId, "breast");
  assert.equal(offer.matchSource, "catalog");
  assert.equal(offer.startsAt, "2026-12-10");
  assert.equal(offer.endsAt, "2026-12-16");
});

test("oferta na dwie całe grupy jest rozdzielana, a oferta ograniczona do marki wymaga uwagi", async () => {
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const offers = [
      {page: 1, productName: "Wszystkie ryże i makarony", groupNames: ["ryże", "makarony"], promotionDescription: "Druga sztuka -40%"},
      {page: 1, productName: "Wybrane kasze marki X", matchedProductName: "produkt", groupNames: ["kasze"], groupRestricted: false},
    ];
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, offers))}]}}]});
  });
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "groups"
    ? [{id: "rice", name: "ryże", productCount: 2}, {id: "pasta", name: "makarony", productCount: 4}, {id: "groats", name: "kasze", productCount: 3}]
    : originalQuery(name, args);
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "complete");
  const offers = JSON.parse(ctx.updates.at(-1).resultJson).offers;
  assert.deepEqual(offers.slice(0, 2).map(offer => offer.matchedGroupId), ["rice", "pasta"]);
  assert.equal(offers[0].promotionDescription, "Druga sztuka -40%");
  assert.equal(offers[2].matchedGroupId, null);
  assert.equal(offers[2].matchedProductId, null);
  assert.equal(offers[2].groupRestricted, true);
});

test("analiza pobiera PDF z R2 zamiast z magazynu Convex i planuje sprzątanie", async () => {
  const fallback = mockFetch({}, []);
  let r2Reads = 0;
  const handler = loadAction(async (url, options = {}) => {
    if (url === "https://example.r2.cloudflarestorage.com/leaflets/test.pdf") {
      r2Reads++;
      return new Response("%PDF-test", {headers: {"content-length": "9"}});
    }
    if (url.includes(":generateContent")) return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    return fallback(url, options);
  });
  const ctx = makeContext();
  ctx.setJob({storageId: undefined, r2File: {key: "leaflets/test.pdf", readUrl: "https://example.r2.cloudflarestorage.com/leaflets/test.pdf", deleteUrl: "https://example.r2.cloudflarestorage.com/leaflets/test.pdf"}});
  ctx.storage.get = async () => { throw new Error("Nie wolno czytać magazynu Convex"); };
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "complete");
  assert.equal(r2Reads, 1);
  assert.deepEqual(ctx.cleanupRequests, [{name: "cleanup", id: "job"}]);
});

test("nieudany odczyt R2 zachowuje zadanie do ponowienia", async () => {
  const handler = loadAction(async () => new Response(null, {status: 503}));
  const ctx = makeContext();
  ctx.setJob({storageId: undefined, r2File: {key: "leaflets/test.pdf", readUrl: "https://example.r2.cloudflarestorage.com/leaflets/test.pdf", deleteUrl: "https://example.r2.cloudflarestorage.com/leaflets/test.pdf"}});
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.ok(ctx.getJob().resumeExpiresAt);
  assert.match(ctx.getJob().error, /Nie udało się pobrać gazetki z R2/);
  assert.deepEqual(ctx.cleanupRequests, []);
});

test("sprzątanie R2 usuwa plik zakończonego zadania i nie dotyka aktywnego", async () => {
  let deletes = 0;
  const handler = loadAction(async (_url, options = {}) => {
    assert.equal(options.method, "DELETE");
    deletes++;
    return new Response(null, {status: 204});
  });
  const ctx = makeContext();
  ctx.setJob({storageId: undefined, r2File: {key: "leaflets/test.pdf", readUrl: "https://example.r2.cloudflarestorage.com/leaflets/test.pdf", deleteUrl: "https://example.r2.cloudflarestorage.com/leaflets/test.pdf"}});
  await handler.deleteR2File(ctx, {id: "job", attempt: 0});
  assert.equal(deletes, 0);
  ctx.setJob({status: "complete"});
  await handler.deleteR2File(ctx, {id: "job", attempt: 0});
  assert.equal(deletes, 1);
  assert.deepEqual(ctx.cleanupRequests, [{name: "cleaned", id: "job", key: "leaflets/test.pdf"}]);
});

test("analizuje kolejne części i po ostatniej nie rozpoczyna gazetki od nowa", async () => {
  const starts = [];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const match = prompt.match(/część (\d+) z (\d+), strony (\d+)–(\d+) z 23/);
    assert.ok(match);
    const start = Number(match[3]);
    starts.push(start);
    const pageCount = Number(match[4]) - start + 1;
    const item = {page: pageCount, productName: `Produkt ${start}`};
    const result = {...compactResult(pageCount, [item]), leafletStartsAt: "2026-12-10", leafletEndsAt: "2026-12-16"};
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(result)}]}}]});
  }, true, undefined, undefined, 23);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.deepEqual(starts, [1, 11, 21]);
  assert.equal(ctx.getJob().status, "complete");
  assert.deepEqual(JSON.parse(ctx.getJob().resultJson).offers.map(item => item.page), [10, 20, 23]);
  assert.ok(ctx.updates.some(update => update.progressJson?.includes("część 2 z 3, strony 11–20 z 23")));
  assert.equal(ctx.queue.length, 0);
});

test("przesyła wszystkie strony rzeczywistego PDF w kolejnych częściach", async () => {
  const {createRequire} = require("node:module");
  const convexRequire = createRequire(path.join(__dirname, "../../../packages/convex/package.json"));
  const {PDFDocument} = convexRequire("pdf-lib");
  const original = await PDFDocument.create();
  for (let i = 0; i < 23; i++) original.addPage([200 + i, 300]);
  const bytes = await original.save();
  const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletPdf.ts"), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const helper = {};
  new Function("require", "exports", code)(convexRequire, helper);
  const uploaded = [];
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url === "https://upload.googleapis.com/file") {
      const fragment = await PDFDocument.load(await options.body.arrayBuffer());
      uploaded.push(fragment.getPages().map(page => page.getWidth()));
    }
    if (url.includes(":generateContent")) {
      const count = uploaded.at(-1).length;
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(count))}]}}]});
    }
    return fallback(url, options);
  }, false, undefined, undefined, undefined, helper.makeLeafletPdfBatch);
  const ctx = makeContext();
  ctx.storage.get = async () => new Blob([bytes], {type: "application/pdf"});
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "complete");
  assert.deepEqual(uploaded.map(pages => pages.length), [10, 10, 3]);
  assert.deepEqual(uploaded.flat(), Array.from({length: 23}, (_, index) => 200 + index));
});

test("po błędzie drugiej części ponawia od niej, zachowując wyniki pierwszej", async () => {
  const starts = [];
  let outage = true;
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const match = prompt.match(/strony (\d+)–(\d+) z 12/);
    assert.ok(match);
    const start = Number(match[1]);
    starts.push(start);
    if (start === 11 && outage) return new Response(null, {status: 503});
    const result = compactResult(Number(match[2]) - start + 1, [{page: 1, productName: start === 1 ? "Mleko" : "Ryż"}]);
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(result)}]}}]});
  }, true, undefined, undefined, 12);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).nextPage, 10);
  assert.deepEqual(starts, [1, 11, 11, 11]);
  outage = false;
  ctx.resume();
  while (ctx.queue.length) await handler(ctx, ctx.queue.shift());
  assert.deepEqual(starts, [1, 11, 11, 11, 11]);
  assert.deepEqual(JSON.parse(ctx.getJob().resultJson).offers.map(item => [item.page, item.productName]), [[1, "Mleko"], [11, "Ryż"]]);
});

test("spóźniona kopia części nie planuje ponownie ani nie usuwa PDF aktywnego zadania", async () => {
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes(":generateContent")) return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(10))}]}}]});
    return fallback(url, options);
  }, false, undefined, undefined, 12);
  const ctx = makeContext();
  const originalMutation = ctx.runMutation;
  ctx.runMutation = async (name, args) => {
    if (name === "saveBatch") ctx.setJob({analysisStateJson: "newer-checkpoint"});
    return originalMutation(name, args);
  };
  let deleted = 0;
  ctx.storage.delete = async () => { deleted++; };
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().analysisStateJson, "newer-checkpoint");
  assert.equal(ctx.getJob().status, "processing");
  assert.equal(ctx.queue.length, 0);
  assert.equal(deleted, 0);
});

test("po trzech błędach analiza kończy się bez użycia płatnego klucza", async () => {
  const requests = [];
  const ctx = makeContext();
  await runJob(loadAction(mockFetch({}, requests), true), ctx);
  assert.equal(requests.length, 3);
  assert.equal(ctx.getJob().status, "failed");
  assert.match(ctx.getJob().error, /Żaden z darmowych modeli/);
  assert.equal(ctx.queue.length, 0);
});

test("stare zaplanowane wywołanie płatnego modelu nie wysyła zapytania", async () => {
  const requests = [];
  const ctx = makeContext();
  ctx.setJob({status: "processing"});
  await loadAction(mockFetch({}, requests), true)(ctx, {id: "job", modelIndex: 3});
  assert.equal(requests.length, 0);
  assert.equal(ctx.getJob().status, "failed");
  assert.match(ctx.getJob().error, /Płatny model został wyłączony/);
});

test("stare zadanie podzielone na partie nie uruchamia nowego zapytania automatycznie", async () => {
  const requests = [];
  const ctx = makeContext();
  ctx.setJob({status: "processing", analysisStateJson: JSON.stringify({nextPage: 10, pageCount: 95, offers: []})});
  await loadAction(mockFetch({}, requests), true)(ctx, {id: "job", modelIndex: 0});
  assert.equal(requests.length, 0);
  assert.equal(ctx.getJob().status, "failed");
  assert.match(ctx.getJob().error, /Zapis pochodzi ze starszej wersji analizy/);
});

test("sukces darmowego modelu nie uruchamia płatnego", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({}, requests);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      requests.push(url);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    }
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(requests.length, 1);
});

test("zapisuje postęp przed odpowiedzią modelu i po jej otrzymaniu", async () => {
  let release;
  let notifyStarted;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) { notifyStarted(); return response; }
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  const task = handler(ctx, {id: "job"});
  await started;
  const inFlight = JSON.parse(ctx.updates.at(-1).progressJson);
  assert.equal(inFlight.models.length, 3);
  assert.equal(inFlight.models[0].status, "running");
  assert.equal(inFlight.models[1].status, "waiting");
  assert.equal(typeof inFlight.models[0].startedAt, "number");
  release(Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]}));
  await task;
  const finished = JSON.parse(ctx.updates.at(-1).progressJson);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(finished.models[0].status, "success");
  assert.equal(finished.models[1].status, "skipped");
  assert.match(finished.models[0].detail, /HTTP 200/);
  assert.ok(finished.models[0].finishedAt >= finished.models[0].startedAt);
});

test("diagnostyka odróżnia liczbę ofert modelu od wyników po filtrowaniu", async () => {
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      const request = JSON.parse(options.body);
      assert.match(request.contents[0].parts[0].text, /Przejrzyj kolejno wszystkie strony przesłanego fragmentu/);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(6, [{page: 1, productName: "Mleko"}, {page: 4, productName: "Ser"}, {page: 4, productName: "Jogurt"}]))}]}}]});
    }
    return fallbackFetch(url, options);
  }, false, offers => ({offers: offers.slice(0, 2), counts: {excluded: 1, duplicates: 0}}), undefined, 6);
  const ctx = makeContext();
  await runJob(handler, ctx);
  const result = JSON.parse(ctx.updates.at(-1).resultJson);
  const trace = result.diagnostics.trace.join("\\n");
  assert.match(trace, /3 ofert przed filtrowaniem; liczba stron PDF: 6; strony z ofertami: 2/);
  assert.match(trace, /Po filtrowaniu: 2 ofert;.*wykluczone produkty: 1/);
  assert.equal(result.offers.length, 2);
});

test("dopasowuje nazwę zwróconą przez AI do istniejącego identyfikatora produktu", async () => {
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      const request = JSON.parse(options.body);
      const prompt = request.contents[0].parts[0].text;
      assert.match(prompt, /każdą pasującą ofertę oznaczoną jako promocyjna/i);
      assert.match(prompt, /Super cena/);
      assert.match(prompt, /kartą lojalnościową lub aplikacją/);
      assert.match(prompt, /system przypisze jej zakres całej gazetki/);
      assert.match(prompt, /podano tylko początek.*pozostaw e=null/);
      const itemSchema = request.generationConfig.responseJsonSchema.properties.offers.items;
      assert.ok(itemSchema.required.includes("m"));
      assert.ok(!itemSchema.required.includes("pct"));
      assert.ok(!("d" in itemSchema.properties));
      assert.ok(!("r" in itemSchema.properties));
      assert.ok(!itemSchema.required.includes("matchedProductId"));
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, [{page: 1, productName: "Produkt z gazetki", matchedProductName: "produkt", dealPrice: 4.5, regularPrice: 6, dealPriceBasis: "100g", regularPriceBasis: "kg", promotionDescription: "Z kartą", unit: "100 g", startsAt: "2026-12-10", endsAt: "2026-12-12", hasOwnDate: true}]))}]}}]});
    }
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => name === "products" ? args.ids.map(id => ({id, name: "produkt"})) : originalQuery(name, args);
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  const result = JSON.parse(ctx.updates.at(-1).resultJson);
  assert.equal(result.offers[0].matchedProductId, "product");
  assert.equal(result.offers[0].matchedProductName, "produkt");
  assert.equal("dealPrice" in result.offers[0], false);
  assert.equal("regularPrice" in result.offers[0], false);
  assert.equal(result.offers[0].promotionDescription, "Z kartą");
  assert.equal(result.offers[0].unit, "100 g");
  assert.equal(result.offers[0].startsAt, "2026-12-10");
  assert.equal(result.offers[0].endsAt, "2026-12-12");
  assert.equal(result.offers[0].hasOwnDate, true);
});

test("termin od podanego dnia otrzymuje koniec gazetki w wyniku analizy", async () => {
  const normalizerSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletNormalization.ts"), "utf8");
  const normalizerCode = ts.transpileModule(normalizerSource, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const normalizer = {};
  new Function("exports", normalizerCode)(normalizer);
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    const result = {...compactResult(1, [{page: 1, productName: "Mleko", startsAt: "2026-12-14", hasOwnDate: true}]), leafletStartsAt: "2026-12-10", leafletEndsAt: "2026-12-16"};
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(result)}]}}]});
  }, false, undefined, normalizer.normalizeLeafletOffers);
  const ctx = makeContext();
  await runJob(handler, ctx);
  const [offer] = JSON.parse(ctx.getJob().resultJson).offers;
  assert.equal(offer.startsAt, "2026-12-14");
  assert.equal(offer.endsAt, "2026-12-16");
});

test("scala duplikaty z różnych partii po przypisaniu dat gazetki", async () => {
  const normalizerCode = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletNormalization.ts"), "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const normalizer = {};
  new Function("exports", normalizerCode)(normalizer);
  const filterCode = ts.transpileModule(fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletOfferFilter.ts"), "utf8"), {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const filter = {};
  new Function("require", "exports", filterCode)(name => {
    if (name === "./leafletProductMatch") return productMatch;
    if (name === "./leafletCategoryMap") return categories;
    throw new Error("Unexpected import: " + name);
  }, filter);
  const fallback = mockFetch({}, []);
  let batch = 0;
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    batch++;
    const offers = batch === 1
      ? [{page: 1, productName: "Margaryna Palma", promotionDescription: "z kartą"}]
      : [{page: 1, productName: "Margaryna Palma", promotionDescription: "Super cena", startsAt: "2026-12-10", endsAt: "2026-12-16", hasOwnDate: true}];
    const result = {...compactResult(10, offers), leafletStartsAt: "2026-12-10", leafletEndsAt: "2026-12-16"};
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(result)}]}}]});
  }, false, filter.filterLeafletOffers, normalizer.normalizeLeafletOffers, 20);
  const ctx = makeContext();
  await runJob(handler, ctx);
  const result = JSON.parse(ctx.getJob().resultJson);
  assert.equal(batch, 2);
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].promotionDescription, "z kartą / Super cena");
  assert.equal(result.filterStats.duplicates, 1);
});

test("Super cena bez ceny i procentu przechodzi pełne przetwarzanie", async () => {
  const normalizerSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletNormalization.ts"), "utf8");
  const normalizerCode = ts.transpileModule(normalizerSource, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const normalizer = {};
  new Function("exports", normalizerCode)(normalizer);
  const filterSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletOfferFilter.ts"), "utf8");
  const filterCode = ts.transpileModule(filterSource, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;
  const filter = {};
  new Function("require", "exports", filterCode)(name => {
    if (name === "./leafletProductMatch") return productMatch;
    if (name === "./leafletCategoryMap") return categories;
    throw new Error("Unexpected import: " + name);
  }, filter);
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      const body = compactResult(1, [{page: 1, productName: "Banany", promotionDescription: "Super cena, tylko z aplikacją"}]);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(body)}]}}]});
    }
    return fallbackFetch(url, options);
  }, false, filter.filterLeafletOffers, normalizer.normalizeLeafletOffers);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  const result = JSON.parse(ctx.updates.at(-1).resultJson);
  assert.equal(result.offers.length, 1);
  assert.equal("dealPrice" in result.offers[0], false);
  assert.equal("regularPrice" in result.offers[0], false);
  assert.match(result.offers[0].promotionDescription, /Super cena/);
});

test("błąd 503 rozpoczęcia przesyłania uruchamia następny darmowy model", async () => {
  let uploadStarts = 0;
  const generated = [];
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes("/upload/v1beta/files") && ++uploadStarts === 1) return new Response(null, {status: 503});
    if (url.includes(":generateContent")) {
      generated.push(url);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    }
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(uploadStarts, 2);
  assert.equal(generated.length, 1);
  assert.match(generated[0], /gemini-3\.1-flash-lite/);
  assert.equal(ctx.updates.at(-1).status, "complete");
  const progress = JSON.parse(ctx.updates.at(-1).progressJson);
  assert.deepEqual(progress.models.map(model => model.status), ["failed", "success", "skipped"]);
  assert.match(progress.models[0].detail, /przygotować PDF/);
  assert.ok(progress.events.some(event => event.includes("HTTP 503")));
});

test("usuwa plik Gemini, którego przetwarzanie się nie powiodło, przed następną próbą", async () => {
  let uploads = 0;
  const removedFiles = [];
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (options.method === "DELETE") { removedFiles.push(url); return new Response(null, {status: 204}); }
    if (url === "https://upload.googleapis.com/file" && ++uploads === 1) {
      return Response.json({file: {name: "files/rejected", uri: "https://example.test/rejected", state: "FAILED"}});
    }
    if (url.includes(":generateContent")) {
      assert.equal(removedFiles.length, 1);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    }
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(uploads, 2);
  assert.equal(removedFiles.length, 2);
  assert.ok(removedFiles[0].endsWith("/files/rejected"));
});

test("po błędzie opracowania końcowego wznawia bez ponownego wywołania AI", async () => {
  let generations = 0;
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes(":generateContent")) {
      generations++;
      const body = {...compactResult(1, [{page: 1, productName: "Mleko"}]), observations: [{k: "data", d: "Nieczytelna data", p: 1}]};
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(body)}]}}]});
    }
    return mockFetch({}, [])(url, options);
  });
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  let failOnce = true;
  ctx.runQuery = async (name, args) => {
    if (name === "ignored" && failOnce) { failOnce = false; throw new Error("temporary query failure"); }
    return originalQuery(name, args);
  };
  let deletedOriginal = 0;
  ctx.storage.delete = async () => { deletedOriginal++; };
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).mode, "whole");
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).aiObservations[0].detail, "Nieczytelna data");
  assert.equal(deletedOriginal, 0);
  ctx.resume();
  while (ctx.queue.length) await handler(ctx, ctx.queue.shift());
  assert.equal(ctx.getJob().status, "complete");
  assert.equal(generations, 1);
  assert.deepEqual(ctx.updates.at(-1).aiObservations, [{kind: "data", detail: "Nieczytelna data", page: 1}]);
  assert.equal(JSON.parse(ctx.getJob().resultJson).offers[0].productName, "Mleko");
  assert.equal(deletedOriginal, 1);
});

test("błąd zapisu uwag płatnej analizy wznawia wynik bez ponownego pytania Gemini", async () => {
  let generations = 0;
  const fallback = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (!url.includes(":generateContent")) return fallback(url, options);
    generations++;
    const body = {...compactResult(1, [{page: 1, productName: "Mleko"}]), observations: [{k: "data", d: "Nieczytelna data", p: 1}]};
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(body)}]}}]});
  }, true);
  const ctx = makeContext();
  ctx.setJob({analysisMode: "paid"});
  const originalMutation = ctx.runMutation;
  let failOnce = true;
  ctx.runMutation = async (name, args) => {
    if (name === "update" && args.status === "complete" && failOnce) { failOnce = false; throw new Error("feedback failure"); }
    return originalMutation(name, args);
  };
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).aiObservations[0].detail, "Nieczytelna data");
  assert.equal(generations, 1);
  ctx.resume();
  while (ctx.queue.length) await handler(ctx, ctx.queue.shift());
  assert.equal(ctx.getJob().status, "complete");
  assert.equal(generations, 1);
  assert.deepEqual(ctx.updates.at(-1).aiObservations, [{kind: "data", detail: "Nieczytelna data", page: 1}]);
});

test("zatrzymanie w trakcie zapytania przerywa oczekiwanie i nie uruchamia kolejnego modelu", async () => {
  let started;
  const generationStarted = new Promise(resolve => { started = resolve; });
  let generations = 0;
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes(":generateContent")) {
      generations++;
      started();
      return new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {once: true});
      });
    }
    return mockFetch({}, [])(url, options);
  }, true);
  const ctx = makeContext();
  const running = runJob(handler, ctx);
  await generationStarted;
  ctx.cancel();
  await running;
  assert.equal(generations, 1);
  assert.equal(ctx.getJob().status, "cancelled");
  assert.equal(ctx.queue.length, 0);
});

test("uszkodzony zapis postępu kończy się błędem zamiast zawiesić zadanie", async () => {
  const ctx = makeContext();
  ctx.setJob({status: "processing", analysisStateJson: "{bad", progressJson: "{bad"});
  const requests = [];
  await runJob(loadAction(mockFetch({}, requests)), ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.match(ctx.getJob().error, /Nie można odczytać zapisanego postępu/);
  assert.equal(requests.length, 0);
});

test("brak dostępu do stanu zatrzymuje analizę bez kolejnych zapytań", async () => {
  const ctx = makeContext();
  const originalQuery = ctx.runQuery;
  ctx.runQuery = async (name, args) => {
    if (name === "status") throw new Error("database unavailable");
    return originalQuery(name, args);
  };
  const requests = [];
  await runJob(loadAction(mockFetch({}, requests), true), ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.match(ctx.getJob().error, /Nie udało się sprawdzić stanu zadania/);
  assert.equal(requests.length, 0);
  assert.equal(ctx.queue.length, 0);
});

test("niepełny wynik Gemini uruchamia następny model", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({}, requests);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      requests.push(url);
      if (requests.length === 1) return Response.json({candidates: [{finishReason: "MAX_TOKENS"}]});
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    }
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(requests.length, 2);
});

test("niepoprawna skrócona oferta uruchamia następny model", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({}, requests);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      requests.push(url);
      const result = requests.length === 1
        ? {pageCount: 1, leafletStartsAt: null, leafletEndsAt: null, offers: [{p: 1, n: "Mleko"}]}
        : compactResult(1);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(result)}]}}]});
    }
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(requests.length, 2);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.deepEqual(JSON.parse(ctx.updates.at(-1).progressJson).models.map(model => model.status), ["failed", "success", "skipped"]);
});

test("analiza przyjmuje gazetkę 40 MiB, a odrzuca plik powyżej 45 MiB", async () => {
  for (const [size, expected] of [[40 * 1024 * 1024, "complete"], [45 * 1024 * 1024 + 1, "failed"]]) {
    const handler = loadAction(async (url, options) => {
      if (url.includes(":generateContent")) return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
      return mockFetch({}, [])(url, options);
    });
    const ctx = makeContext();
    ctx.storage.get = async () => ({size, slice: () => new Blob(["%PDF-"]), arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45]).buffer});
    await runJob(handler, ctx);
    assert.equal(ctx.updates.at(-1).status, expected);
    if (expected === "failed") assert.match(ctx.updates.at(-1).error, /45 MiB/);
  }
});
