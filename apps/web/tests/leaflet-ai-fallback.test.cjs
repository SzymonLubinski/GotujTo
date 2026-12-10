const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const matchSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletProductMatch.ts"), "utf8");
const matchCode = ts.transpileModule(matchSource, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const productMatch = {};
new Function("exports", matchCode)(productMatch);

function loadAction(fetchMock, usePaidKey = false, filterOffers = offers => ({offers, counts: {excluded: 0, duplicates: 0}}), normalizeOffers = offers => offers, batchPageCount = 1, batchFactory) {
  const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/leafletAnalyze.ts"), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
  const identity = value => value;
  const v = new Proxy({}, {get: () => () => ({})});
  const functions = {internalAction: identity, internalMutation: identity, internalQuery: identity, mutation: identity, query: identity};
  const modules = {
    "./_generated/server": functions,
    "./_generated/api": {internal: {leafletAnalyze: {analyze: "next"}, leafletGemini: {getInternal: "job", update: "update", markFailed: "failed", getCurrentProducts: "products"}, leafletIgnored: {getForNames: "ignored"}, leafletAliases: {getForNames: "aliases"}}},
    "convex/values": {v},
    "../shared/data/stableData": {stores: ["sklep"]},
    "./lib/requireAdmin": {requireAdmin() {}},
    "./lib/leafletDates": {leafletCalendar: () => [{date: "2026-12-09", weekday: "środa"}]},
    "./lib/leafletGeminiDiagnostics": {inspectGeminiResponse: async response => ({line: `HTTP ${response.status}`, modelVersion: null})},
    "./lib/leafletProductMatch": productMatch,
    "./lib/leafletOfferFilter": {filterLeafletOffers: filterOffers},
    "./lib/leafletNormalization": {normalizeLeafletOffers: normalizeOffers},
    "./lib/leafletPdf": {makeLeafletPdfBatch: batchFactory ?? (async (bytes, startPage) => ({data: bytes, pageCount: batchPageCount, startPage, endPage: Math.min(startPage + 10, batchPageCount)}))},
    "./lib/leafletLimits": {MAX_LEAFLET_BYTES: 45 * 1024 * 1024},
    "./products-catalog.json": [{_id: "product", name: "produkt"}],
  };
  const exports = {};
  new Function("require", "exports", "fetch", "process", code)(name => {
    if (!(name in modules)) throw new Error("Unexpected import: " + name);
    return modules[name];
  }, exports, fetchMock, {env: {GEMINI_API_KEY: "free-test", ...(usePaidKey ? {GEMINI_PAID_API_KEY: "paid-test"} : {})}});
  return exports.analyze.handler;
}

function makeContext() {
  const updates = [];
  const queue = [];
  const job = {status: "queued", storageId: "pdf", fileName: "gazetka.pdf", store: "sklep"};
  return {
    updates,
    queue,
    scheduler: {runAfter: async (_, name, args) => { assert.equal(name, "next"); queue.push(args); }},
    runQuery: async name => name === "job" ? {...job} : [],
    runMutation: async (name, update) => {
      if (name === "failed") {
        const patch = {...update, status: "failed", ...(update.resumable ? {resumeExpiresAt: Date.now() + 86400000} : {analysisStateJson: undefined})};
        updates.push(patch); Object.assign(job, patch);
        return update.resumable;
      }
      updates.push(update); Object.assign(job, update);
    },
    getJob: () => ({...job}),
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
    p: offer.page, n: offer.productName, m: offer.matchedProductName ?? null,
    c: offer.promotionDescription ?? null, u: offer.unit ?? null,
    s: offer.startsAt ?? null, e: offer.endsAt ?? null, h: offer.hasOwnDate ?? false,
  }))};
}

test("po trzech nieudanych próbach korzysta z osobnego płatnego projektu Gemini", async () => {
  const calls = [];
  let uploads = 0;
  const handler = loadAction(async (url, options = {}) => {
    if (options.method === "DELETE") { calls.push(["delete", options.headers["x-goog-api-key"]]); return new Response(null, {status: 204}); }
    if (url.includes("/upload/v1beta/files")) { calls.push(["init", options.headers["x-goog-api-key"]]); return new Response("{}", {status: 200, headers: {"x-goog-upload-url": "https://upload.googleapis.com/file"}}); }
    if (url === "https://upload.googleapis.com/file") { uploads++; return Response.json({file: {name: "files/test" + uploads, uri: "https://example.test/" + uploads, state: "ACTIVE"}}); }
    if (url.includes(":generateContent")) {
      const body = JSON.parse(options.body);
      assert.equal(body.generationConfig.thinkingConfig?.thinkingLevel, url.includes("gemini-3.6-flash") ? "LOW" : undefined);
      assert.equal(body.generationConfig.mediaResolution, undefined);
      assert.equal(body.contents[0].parts[1].file_data.mime_type, "application/pdf");
      assert.doesNotMatch(body.contents[0].parts[0].text, /\[\"product\",\"produkt\"\]/);
      assert.match(body.contents[0].parts[0].text, /Katalog nazw:/);
      calls.push(["model", url, options.headers["x-goog-api-key"], body.contents[0].parts[1].file_data.file_uri]);
      if (options.headers["x-goog-api-key"] === "free-test") return new Response(null, {status: 503});
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    }
    throw new Error("Unexpected request");
  }, true);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  const models = calls.filter(call => call[0] === "model");
  assert.deepEqual(models.map(call => call[1].split("/models/")[1].split(":")[0]), ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.1-flash-lite"]);
  assert.deepEqual(models.map(call => call[2]), ["free-test", "free-test", "free-test", "paid-test"]);
  assert.equal(models[3][3], "https://example.test/4");
  assert.deepEqual(calls.filter(call => call[0] === "init").map(call => call[1]), ["free-test", "free-test", "free-test", "paid-test"]);
  assert.deepEqual(calls.filter(call => call[0] === "delete").map(call => call[1]), ["free-test", "free-test", "free-test", "paid-test"]);
  const result = JSON.parse(ctx.updates.at(-1).resultJson);
  assert.equal(result.diagnostics.requestedModel, "gemini-3.1-flash-lite");
  const progress = JSON.parse(ctx.updates.at(-1).progressJson);
  assert.deepEqual(progress.models.map(model => model.status), ["failed", "failed", "failed", "success"]);
  assert.match(progress.models[0].detail, /HTTP 503/);
  assert.match(progress.models[3].detail, /HTTP 200/);
  assert.doesNotMatch(JSON.stringify(result.diagnostics), /free-test|paid-test|example\\.test/);
});

test("brak klucza płatnego kończy analizę po trzech modelach Google", async () => {
  const requests = [];
  const ctx = makeContext();
  await runJob(loadAction(mockFetch({}, requests)), ctx);
  assert.equal(requests.filter(value => typeof value === "string").length, 3);
  assert.equal(ctx.updates.at(-1).status, "failed");
  assert.match(ctx.updates.at(-1).error, /Płatny model nie jest skonfigurowany/);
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
  assert.equal(inFlight.models.length, 4);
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
      assert.match(request.contents[0].parts[0].text, /Przejrzyj kolejno wszystkie strony tego fragmentu/);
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
  assert.deepEqual(progress.models.map(model => model.status), ["failed", "success", "skipped", "skipped"]);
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

test("po trzech błędach przesyłania przechodzi do płatnego projektu Gemini", async () => {
  let uploadStarts = 0;
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes("/upload/v1beta/files") && ++uploadStarts <= 3) return new Response(null, {status: 503});
    if (url.includes(":generateContent")) {
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1))}]}}]});
    }
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.equal(uploadStarts, 4);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.deepEqual(JSON.parse(ctx.updates.at(-1).progressJson).models.map(model => model.status), ["failed", "failed", "failed", "success"]);
});

test("błąd przesłania drugiej partii ponawia tylko tę partię i zachowuje wcześniejsze oferty", async () => {
  let uploadAttempts = 0;
  let deletedOriginal = 0;
  const generatedPages = [];
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url === "https://upload.googleapis.com/file" && ++uploadAttempts === 2) return new Response(null, {status: 503});
    if (url.includes(":generateContent")) {
      assert.equal(deletedOriginal, 0);
      const prompt = JSON.parse(options.body).contents[0].parts[0].text;
      const firstPage = Number(prompt.match(/oryginalne strony (\d+)–/)[1]);
      generatedPages.push(firstPage);
      const text = JSON.stringify(compactResult(firstPage === 1 ? 10 : 2, [{page: 1, productName: firstPage === 1 ? "Mleko" : "Ryż"}]));
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text}]}}]});
    }
    return fallbackFetch(url, options);
  }, false, undefined, undefined, 12);
  const ctx = makeContext();
  ctx.storage.delete = async () => { deletedOriginal++; };
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(uploadAttempts, 3);
  assert.deepEqual(generatedPages, [1, 11]);
  assert.deepEqual(JSON.parse(ctx.updates.at(-1).resultJson).offers.map(offer => [offer.page, offer.productName]), [[1, "Mleko"], [11, "Ryż"]]);
  assert.equal(deletedOriginal, 1);
});

test("po nieudanym przesłaniu we wszystkich modelach zgłasza błąd bez pełnego wyniku", async () => {
  let uploadStarts = 0;
  let deletedOriginal = 0;
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes("/upload/v1beta/files") && ++uploadStarts > 1) return new Response(null, {status: 503});
    if (url.includes(":generateContent")) {
      const text = JSON.stringify(compactResult(10, [{page: 1, productName: "Mleko"}]));
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text}]}}]});
    }
    return fallbackFetch(url, options);
  }, true, undefined, undefined, 12);
  const ctx = makeContext();
  ctx.storage.delete = async () => { deletedOriginal++; };
  await runJob(handler, ctx);
  assert.equal(uploadStarts, 5);
  assert.equal(ctx.updates.at(-1).status, "failed");
  assert.equal(ctx.updates.at(-1).resultJson, undefined);
  assert.match(ctx.updates.at(-1).error, /Wyczerpano próby analizy Gemini/);
  assert.deepEqual(JSON.parse(ctx.updates.at(-1).progressJson).models.map(model => model.status), ["failed", "failed", "failed", "failed"]);
  const savedStates = ctx.updates.filter(update => update.analysisStateJson !== undefined);
  assert.equal(savedStates.length, 1);
  assert.equal(JSON.parse(savedStates[0].analysisStateJson).offers[0].productName, "Mleko");
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).nextPage, 10);
  assert.equal(deletedOriginal, 0);
});

test("analizuje cały PDF partiami, ponawia tylko nieudaną partię i zachowuje daty gazetki", async () => {
  const normalizerSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletNormalization.ts"), "utf8");
  const normalizer = {};
  new Function("exports", ts.transpileModule(normalizerSource, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText)(normalizer);
  const requests = [];
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options) => {
    if (!url.includes(":generateContent")) return fallbackFetch(url, options);
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const match = prompt.match(/oryginalne strony (\d+)–(\d+) z 23/);
    assert.ok(match);
    const first = Number(match[1]);
    requests.push(first);
    if (first === 11 && requests.filter(n => n === 11).length === 1) return new Response(null, {status: 503});
    const end = Number(match[2]);
    const response = compactResult(999, [
      {page: 1, productName: "Produkt " + first, startsAt: null, endsAt: null},
      {page: end - first + 1, productName: "Produkt " + end, startsAt: null, endsAt: null},
    ]);
    if (first === 1) { response.leafletStartsAt = "2026-12-10"; response.leafletEndsAt = "2026-12-16"; }
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(response)}]}}]});
  }, false, undefined, normalizer.normalizeLeafletOffers, 23);
  const ctx = makeContext();
  let deletes = 0;
  ctx.storage.delete = async () => { deletes++; };
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  const result = JSON.parse(ctx.updates.at(-1).resultJson);
  assert.deepEqual(requests, [1, 11, 11, 21]);
  assert.deepEqual(result.offers.map(offer => offer.page), [1, 10, 11, 20, 21, 23]);
  assert.equal(result.source.pageCount, 23);
  assert.ok(result.offers.every(offer => offer.startsAt === "2026-12-10" && offer.endsAt === "2026-12-16"));
  assert.equal(deletes, 1);
  assert.equal(ctx.updates.at(-1).analysisStateJson, "");
});

test("przesyła do Gemini wszystkie partie z prawdziwego wielostronicowego PDF", async () => {
  const {createRequire} = require("node:module");
  const convexRequire = createRequire(path.join(__dirname, "../../../packages/convex/package.json"));
  const {PDFDocument} = convexRequire("pdf-lib");
  const helperSource = fs.readFileSync(path.join(__dirname, "../../../packages/convex/lib/leafletPdf.ts"), "utf8");
  const helper = {};
  new Function("require", "exports", ts.transpileModule(helperSource, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText)(convexRequire, helper);
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 12; i++) pdf.addPage([100 + i, 200]);
  const bytes = await pdf.save();
  const widths = [];
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (url === "https://upload.googleapis.com/file") {
      const fragment = await PDFDocument.load(await options.body.arrayBuffer());
      widths.push(fragment.getPages().map(page => page.getWidth()));
    }
    if (url.includes(":generateContent")) {
      const text = JSON.stringify(compactResult(widths.at(-1).length));
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text}]}}]});
    }
    return fallbackFetch(url, options);
  }, false, undefined, undefined, undefined, helper.makeLeafletPdfBatch);
  const ctx = makeContext();
  ctx.storage.get = async () => new Blob([bytes], {type: "application/pdf"});
  await runJob(handler, ctx);
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.deepEqual(widths, [Array.from({length: 10}, (_, i) => 100 + i), [110, 111]]);
  assert.equal(JSON.parse(ctx.updates.at(-1).resultJson).source.pageCount, 12);
});

test("błąd wszystkich modeli w kolejnej partii nie jest zgłaszany jako pełny wynik", async () => {
  const starts = [];
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (!url.includes(":generateContent")) return fallbackFetch(url, options);
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const start = Number(prompt.match(/oryginalne strony (\d+)–/)[1]);
    starts.push(start);
    if (start > 1) return new Response(null, {status: 503});
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(10, [{page: 1, productName: "Mleko"}]))}]}}]});
  }, true, undefined, undefined, 12);
  const ctx = makeContext();
  await runJob(handler, ctx);
  assert.deepEqual(starts, [1, 11, 11, 11, 11]);
  assert.equal(ctx.updates.at(-1).status, "failed");
  assert.equal(ctx.updates.at(-1).resultJson, undefined);
  assert.match(ctx.updates.at(-1).error, /Płatny model Gemini nie zakończył analizy/);
});

test("po błędzie wznawia od drugiej partii i łączy ją z wcześniejszymi wynikami", async () => {
  const starts = [];
  let outage = true;
  let deletedOriginal = 0;
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction(async (url, options = {}) => {
    if (!url.includes(":generateContent")) return fallbackFetch(url, options);
    const prompt = JSON.parse(options.body).contents[0].parts[0].text;
    const start = Number(prompt.match(/oryginalne strony (\d+)–/)[1]);
    starts.push(start);
    if (start === 11 && outage) return new Response(null, {status: 503});
    const result = compactResult(10, [{page: 1, productName: start === 1 ? "Mleko" : "Ryż"}]);
    if (start === 1) { result.leafletStartsAt = "2026-12-10"; result.leafletEndsAt = "2026-12-16"; }
    return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(result)}]}}]});
  }, true, undefined, undefined, 12);
  const ctx = makeContext();
  ctx.storage.delete = async () => { deletedOriginal++; };
  await runJob(handler, ctx);
  assert.equal(ctx.getJob().status, "failed");
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).nextPage, 10);
  assert.equal(deletedOriginal, 0);
  outage = false;
  ctx.resume();
  while (ctx.queue.length) await handler(ctx, ctx.queue.shift());
  assert.deepEqual(starts, [1, 11, 11, 11, 11, 11]);
  const completed = ctx.getJob();
  assert.equal(completed.status, "complete");
  assert.deepEqual(JSON.parse(completed.resultJson).offers.map(offer => [offer.page, offer.productName]), [[1, "Mleko"], [11, "Ryż"]]);
  assert.equal(completed.analysisStateJson, "");
  assert.equal(deletedOriginal, 1);
});

test("po błędzie opracowania końcowego wznawia bez ponownego wywołania AI", async () => {
  let generations = 0;
  const handler = loadAction(async (url, options = {}) => {
    if (url.includes(":generateContent")) {
      generations++;
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify(compactResult(1, [{page: 1, productName: "Mleko"}]))}]}}]});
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
  assert.equal(JSON.parse(ctx.getJob().analysisStateJson).nextPage, 1);
  assert.equal(deletedOriginal, 0);
  ctx.resume();
  while (ctx.queue.length) await handler(ctx, ctx.queue.shift());
  assert.equal(ctx.getJob().status, "complete");
  assert.equal(generations, 1);
  assert.equal(JSON.parse(ctx.getJob().resultJson).offers[0].productName, "Mleko");
  assert.equal(deletedOriginal, 1);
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
  assert.deepEqual(JSON.parse(ctx.updates.at(-1).progressJson).models.map(model => model.status), ["failed", "success", "skipped", "skipped"]);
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
