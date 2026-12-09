const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function loadAction(fetchMock, useOpenRouter = false) {
  const source = fs.readFileSync(path.join(__dirname, "../../../packages/convex/leafletAnalyze.ts"), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
  const identity = value => value;
  const v = new Proxy({}, {get: () => () => ({})});
  const functions = {internalAction: identity, internalMutation: identity, internalQuery: identity, mutation: identity, query: identity};
  const modules = {
    "./_generated/server": functions,
    "./_generated/api": {internal: {leafletGemini: {getInternal: "job", update: "update", getCurrentProducts: "products"}, leafletIgnored: {getForNames: "ignored"}, leafletAliases: {getForNames: "aliases"}}},
    "convex/values": {v},
    "../shared/data/stableData": {stores: ["sklep"]},
    "./lib/requireAdmin": {requireAdmin() {}},
    "./lib/leafletDates": {leafletCalendar: () => [{date: "2026-12-09", weekday: "środa"}]},
    "./lib/leafletGeminiDiagnostics": {inspectGeminiResponse: async response => ({line: `HTTP ${response.status}`, modelVersion: null})},
    "./lib/leafletProductMatch": {filterIgnoredLeafletOffers: offers => ({offers}), normalizeLeafletProductName: name => name, resolveLeafletProduct: () => ({}), resolveRememberedProduct: () => null},
    "./lib/leafletOfferFilter": {filterLeafletOffers: offers => ({offers, counts: {}})},
    "./lib/leafletNormalization": {normalizeLeafletOffers: offers => offers},
    "./lib/leafletLimits": {MAX_LEAFLET_BYTES: 45 * 1024 * 1024},
    "./products-catalog.json": [{_id: "product", name: "produkt"}],
  };
  const exports = {};
  new Function("require", "exports", "fetch", "process", code)(name => {
    if (!(name in modules)) throw new Error("Unexpected import: " + name);
    return modules[name];
  }, exports, fetchMock, {env: {GEMINI_API_KEY: "test", OPENAI_API_KEY: "test", ...(useOpenRouter ? {OPENROUTER_API_KEY: "test"} : {})}});
  return exports.analyze.handler;
}

function makeContext() {
  const updates = [];
  return {
    updates,
    runQuery: async name => name === "job" ? {status: "queued", storageId: "pdf", fileName: "gazetka.pdf", store: "sklep"} : [],
    runMutation: async (_, update) => { updates.push(update); },
    storage: {
      get: async () => new Blob(["%PDF-test"], {type: "application/pdf"}),
      getUrl: async () => "https://example.test/gazetka.pdf",
      delete: async () => {},
    },
  };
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

test("po niedostępności modeli Google analiza przechodzi do OpenAI", async () => {
  const requests = [];
  const handler = loadAction(mockFetch({status: "completed", output: [{content: [{type: "output_text", text: JSON.stringify({pageCount: 1, offers: []})}]}]}, requests));
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.equal(requests.filter(value => typeof value === "string").length, 5);
  const request = requests.at(-1);
  assert.equal(request.model, "gpt-4.1-mini");
  assert.equal(request.store, false);
  assert.equal(request.input[0].content[1].file_url, "https://example.test/gazetka.pdf");
  const update = ctx.updates.at(-1);
  assert.equal(update.status, "complete");
  assert.equal(JSON.parse(update.resultJson).diagnostics.requestedModel, "gpt-4.1-mini");
});

test("niepełna odpowiedź OpenAI nie zostaje zapisana jako poprawna", async () => {
  const handler = loadAction(mockFetch({status: "incomplete", output: []}, []));
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.equal(ctx.updates.at(-1).status, "failed");
});

test("poprawny wynik Google nie uruchamia płatnego dostawcy zapasowego", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({}, requests);
  const handler = loadAction(async (url, options) => {
    if (url.includes(":generateContent")) {
      requests.push(url);
      return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify({pageCount: 1, offers: []})}]}}]});
    }
    if (url === "https://api.openai.com/v1/responses") throw new Error("Nieoczekiwane wywołanie OpenAI");
    return fallbackFetch(url, options);
  });
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(requests.length, 1);
});

test("awaria przesyłania Google nie blokuje analizy OpenAI", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({status: "completed", output: [{content: [{type: "output_text", text: JSON.stringify({pageCount: 1, offers: []})}]}]}, requests);
  const handler = loadAction((url, options) => url.includes("/upload/v1beta/files") ? new Response(null, {status: 503}) : fallbackFetch(url, options));
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(requests.at(-1).model, "gpt-4.1-mini");
});

test("OpenRouter analizuje PDF po awarii Google przed użyciem OpenAI", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({}, requests);
  const handler = loadAction(async (url, options) => {
    if (url === "https://openrouter.ai/api/v1/responses") {
      requests.push(JSON.parse(options.body));
      return Response.json({status: "completed", model: "meta/muse-ember-1.1:free", output: [{content: [{type: "output_text", text: JSON.stringify({pageCount: 1, offers: [{page: 1, productName: "Mleko", matchedProductId: null, dealPrice: 3, regularPrice: 4, promotionDescription: null, unit: null, startsAt: null, endsAt: null}]})}]}]});
    }
    if (url === "https://api.openai.com/v1/responses") throw new Error("Nieoczekiwane wywołanie OpenAI");
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  const request = requests.at(-1);
  assert.equal(request.model, "meta/muse-ember-1.1:free");
  assert.equal(request.plugins[0].pdf.engine, "native");
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(JSON.parse(ctx.updates.at(-1).resultJson).diagnostics.requestedModel, request.model);
});

test("pusta odpowiedź OpenRouter uruchamia OpenAI", async () => {
  const requests = [];
  const fallbackFetch = mockFetch({status: "completed", output: [{content: [{type: "output_text", text: JSON.stringify({pageCount: 1, offers: []})}]}]}, requests);
  const handler = loadAction((url, options) => url === "https://openrouter.ai/api/v1/responses"
    ? Response.json({status: "completed", output: [{content: [{type: "output_text", text: JSON.stringify({pageCount: 1, offers: []})}]}]})
    : fallbackFetch(url, options), true);
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.equal(ctx.updates.at(-1).status, "complete");
  assert.equal(requests.at(-1).model, "gpt-4.1-mini");
  assert.ok(JSON.parse(ctx.updates.at(-1).resultJson).diagnostics.trace.some(line => line.includes("model nie zwrócił żadnych ofert")));
});

test("błędy wszystkich dostawców zapisują diagnostykę bez danych żądań", async () => {
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction((url, options) => {
    if (url === "https://openrouter.ai/api/v1/responses") return Response.json({error: {message: "Insufficient credits: confidential details"}}, {status: 402});
    if (url === "https://api.openai.com/v1/responses") return Response.json({error: {code: "insufficient_quota", message: "confidential details"}}, {status: 429});
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  const update = ctx.updates.at(-1);
  assert.equal(update.status, "failed");
  assert.match(update.error, /Diagnostyka:/);
  assert.match(update.error, /OpenRouter.*HTTP 402/);
  assert.match(update.error, /OpenRouter: niewystarczające środki lub limit kredytów/);
  assert.match(update.error, /OpenAI.*HTTP 429/);
  assert.match(update.error, /OpenAI: kod insufficient_quota/);
  assert.doesNotMatch(update.error, /example\.test|Bearer|confidential details/);
});

test("diagnostyka rozpoznaje źródło limitu OpenRouter bez ujawniania danych odpowiedzi", async () => {
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction((url, options) => {
    if (url === "https://openrouter.ai/api/v1/responses") return Response.json({error: {code: 402, message: "private details", metadata: {limit_source: "openrouter_key_limit"}}}, {status: 402});
    if (url === "https://api.openai.com/v1/responses") return Response.json({error: {code: "credit_balance_exhausted"}}, {status: 429});
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.match(ctx.updates.at(-1).error, /osiągnięty limit klucza API \(openrouter_key_limit\)/);
  assert.doesNotMatch(ctx.updates.at(-1).error, /private details/);
});

test("diagnostyka OpenRouter pokazuje budżet i ustawienia bez ujawniania danych klucza", async () => {
  const fallbackFetch = mockFetch({}, []);
  const handler = loadAction((url, options) => {
    if (url === "https://openrouter.ai/api/v1/responses") return Response.json({error: {metadata: {limit_source: "openrouter_credits", reason: "weight_exceeds_budget"}, message: "private details"}}, {status: 402, headers: {"retry-after": "60"}});
    if (url === "https://openrouter.ai/api/v1/key") return Response.json({data: {is_free_tier: true, limit: 0, limit_remaining: 0, usage: 0, label: "secret-label", creator_user_id: "secret-owner"}});
    if (url === "https://api.openai.com/v1/responses") return Response.json({error: {code: "credit_balance_exhausted"}}, {status: 429});
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  const message = ctx.updates.at(-1).error;
  assert.match(message, /weight_exceeds_budget/);
  assert.match(message, /format PDF: native/);
  assert.match(message, /ponowienia 60 s/);
  assert.match(message, /status free tier: tak/);
  assert.match(message, /pozostały limit klucza USD: 0/);
  assert.doesNotMatch(message, /secret-label|secret-owner|private details|example\.test|Bearer/);
});

test("błąd sprawdzenia klucza OpenRouter nie przerywa przejścia do OpenAI", async () => {
  const fallbackFetch = mockFetch({status: "completed", output: [{content: [{type: "output_text", text: JSON.stringify({pageCount: 1, offers: []})}]}]}, []);
  const handler = loadAction((url, options) => {
    if (url === "https://openrouter.ai/api/v1/responses") return new Response(null, {status: 429});
    if (url === "https://openrouter.ai/api/v1/key") throw new Error("secret detail");
    return fallbackFetch(url, options);
  }, true);
  const ctx = makeContext();
  await handler(ctx, {id: "job"});
  assert.equal(ctx.updates.at(-1).status, "complete");
  const trace = JSON.parse(ctx.updates.at(-1).resultJson).diagnostics.trace.join("\n");
  assert.match(trace, /nie udało się sprawdzić ustawień klucza/);
  assert.doesNotMatch(trace, /secret detail/);
});

test("analiza przyjmuje gazetkę 40 MiB, a odrzuca plik powyżej 45 MiB", async () => {
  for (const [size, expected] of [[40 * 1024 * 1024, "complete"], [45 * 1024 * 1024 + 1, "failed"]]) {
    const handler = loadAction(async (url, options) => {
      if (url.includes(":generateContent")) return Response.json({candidates: [{finishReason: "STOP", content: {parts: [{text: JSON.stringify({pageCount: 1, offers: []})}]}}]});
      return mockFetch({}, [])(url, options);
    });
    const ctx = makeContext();
    ctx.storage.get = async () => ({size, slice: () => new Blob(["%PDF-"])});
    await handler(ctx, {id: "job"});
    assert.equal(ctx.updates.at(-1).status, expected);
    if (expected === "failed") assert.match(ctx.updates.at(-1).error, /45 MiB/);
  }
});
