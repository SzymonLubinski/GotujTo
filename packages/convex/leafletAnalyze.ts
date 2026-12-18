"use node";

import {internalAction} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {leafletCalendar} from "./lib/leafletDates";
import {inspectGeminiResponse} from "./lib/leafletGeminiDiagnostics";
import {catalogProductIdForName, catalogProductIdForOffer, filterIgnoredLeafletOffers, indexCatalogNames, isUnrestrictedGroupOffer, normalizeLeafletProductName, resolveLeafletProduct, resolveRememberedProduct} from "./lib/leafletProductMatch";
import {filterLeafletOffers} from "./lib/leafletOfferFilter";
import {LEAFLET_CATEGORIES, LEAFLET_CATEGORY_MAP} from "./lib/leafletCategoryMap";
import {normalizeLeafletOffers} from "./lib/leafletNormalization";
import {MAX_LEAFLET_BYTES} from "./lib/leafletLimits";
import {LEAFLET_BATCH_SIZE, makeLeafletPdfBatch} from "./lib/leafletPdf";
import productsCatalog from "./products-catalog.json";

const internalJobs = (internal as any).leafletGemini;
const MAX_BYTES = MAX_LEAFLET_BYTES;
const LEAFLET_MODEL = "gemini-flash-lite-latest";
const GOOGLE_MODELS = [LEAFLET_MODEL, "gemini-3.1-flash-lite", "gemini-3.6-flash"];
const PAID_MODEL = "gemini-3.8-flash";
const MODEL_TIMEOUT_MS = 240000;
const MAX_OUTPUT_TOKENS = 65536;
class PublicError extends Error {}
class AnalysisStopped extends Error {}
class AnalysisControlError extends Error {}

export const analyze = internalAction({
  args: {id: v.id("leafletAnalysisJobs"), modelIndex: v.optional(v.number())},
  handler: async (ctx, {id, modelIndex = 0}) => {
    // The job is fetched through an internal query; credentials are never sent to the browser.
    const job = await ctx.runQuery(internalJobs.getInternal, {id});
    if (!Number.isInteger(modelIndex) || modelIndex < 0 || modelIndex > 3 || !job || !["queued", "processing"].includes(job.status) || (modelIndex > 0 && job.status !== "processing")) return;
    const paid = job.analysisMode === "paid";
    if (paid && modelIndex !== 0) return;
    const selectedModels = paid ? [PAID_MODEL] : GOOGLE_MODELS;
    const remoteFiles: {name: string; key: string}[] = [];
    let previous: any = null;
    try { if (job.status === "processing" && job.progressJson) previous = JSON.parse(job.progressJson); }
    catch { /* Older or damaged progress logs must not leave the job stuck. */ }
    let invalidState = false;
    type AiObservation = {kind: "dopasowanie" | "data" | "czytelnosc" | "inne"; detail: string; page?: number};
    let state: {mode?: string; nextPage?: number; pageCount: number | null; leafletStartsAt: string | null; leafletEndsAt: string | null; offers: Record<string, unknown>[]; aiObservations?: AiObservation[]; usedModel?: string; modelVersion?: string | null} = {nextPage: 0, pageCount: null, leafletStartsAt: null, leafletEndsAt: null, offers: []};
    try { if (job.analysisStateJson) state = JSON.parse(job.analysisStateJson); }
    catch { invalidState = true; }
    const trace: string[] = Array.isArray(previous?.events) ? previous.events.filter((event: unknown): event is string => typeof event === "string") : [];
    const hasPreviousModels = Array.isArray(previous?.models) && previous.models.length >= selectedModels.length && previous.models.slice(0, selectedModels.length).every((entry: unknown) => entry && typeof entry === "object");
    const models: {model: string; status: "waiting" | "running" | "success" | "failed" | "skipped"; startedAt: number | null; finishedAt: number | null; detail: string}[] = modelIndex > 0 && hasPreviousModels ? previous.models.slice(0, selectedModels.length) : selectedModels.map(model => ({model, status: "waiting", startedAt: null, finishedAt: null, detail: ""}));
    let modelVersion: string | null = null;
    let usedModel: string = selectedModels[0];
    let stage = "przygotowanie";
    let batchLabel = "";
    let continuing = false;
    let pdfReady = !!job.analysisStateJson;
    let retained = false;
    function progressJson() { return JSON.stringify({stage: batchLabel ? `${batchLabel} · ${stage}` : stage, models, events: trace.slice(-30)}); }
    async function publishProgress() {
      if (!await ctx.runMutation(internalJobs.update, {id, status: "processing", progressJson: progressJson()})) throw new AnalysisStopped();
    }
    async function ensureActive() {
      let status: string | null;
      try { status = await ctx.runQuery(internalJobs.getStatus, {id}); }
      catch { throw new AnalysisControlError(); }
      if (status !== "processing" && status !== "queued") throw new AnalysisStopped();
    }
    async function controlledFetch(url: string, options: RequestInit, timeoutMs: number): Promise<Response> {
      await ensureActive();
      const controller = new AbortController();
      let controlError: Error | null = null;
      let checking = false;
      let done = false;
      const timer = setInterval(() => {
        if (checking || done) return;
        checking = true;
        void ensureActive().catch(error => {
          if (!done) { controlError = error; controller.abort(); }
        }).finally(() => { checking = false; });
      }, 2000);
      try {
        return await fetch(url, {...options, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])});
      } catch (error) {
        if (controlError) throw controlError;
        throw error;
      } finally { done = true; clearInterval(timer); }
    }
    async function scheduleNext(nextModel: number) {
      if (!await ctx.runMutation(internalJobs.scheduleNext, {id, modelIndex: nextModel})) throw new AnalysisStopped();
      continuing = true;
    }
    async function record(response: Response, label: string, started: number) {
      const diagnostic = await inspectGeminiResponse(response, label, Date.now() - started);
      trace.push(diagnostic.line);
      if (diagnostic.modelVersion) modelVersion = diagnostic.modelVersion;
      await publishProgress();
      return diagnostic.line;
    }
    const key = paid ? process.env.GEMINI_PAID_API_KEY : process.env.GEMINI_API_KEY;
    try {
      await publishProgress();
      if (invalidState || !state || !Array.isArray(state.offers) || (state.pageCount !== null && (!Number.isInteger(state.pageCount) || state.pageCount < 1))) {
        throw new PublicError("Nie można odczytać zapisanego postępu analizy. Odrzuć go i rozpocznij analizę ponownie.");
      }
      let sourcePdf: Blob | null = null;
      if (job.r2File) {
        pdfReady = true;
        let response: Response;
        try { response = await controlledFetch(job.r2File.readUrl, {}, 90000); }
        catch (error) {
          if (error instanceof AnalysisStopped || error instanceof AnalysisControlError) throw error;
          throw new PublicError("Nie udało się pobrać gazetki z R2. Ponów analizę.");
        }
        if (!response.ok) throw new PublicError("Nie udało się pobrać gazetki z R2. Ponów analizę.");
        const contentLength = response.headers.get("content-length");
        if (contentLength && Number(contentLength) > MAX_BYTES) throw new PublicError("Plik PDF przekracza 45 MiB.");
        sourcePdf = await response.blob();
      } else if (job.storageId) sourcePdf = await ctx.storage.get(job.storageId);
      if (!sourcePdf || sourcePdf.size < 5 || sourcePdf.size > MAX_BYTES) throw new PublicError("Plik PDF jest niedostępny lub przekracza 45 MiB.");
      const signature = new TextDecoder().decode(await sourcePdf.slice(0, 5).arrayBuffer());
      if (signature !== "%PDF-") throw new PublicError("Przesłany plik nie jest plikiem PDF.");
      pdfReady = true;
      if (modelIndex >= selectedModels.length) throw new PublicError("Płatny model został wyłączony. Ponów analizę, aby użyć wyłącznie darmowych modeli.");
      if (job.analysisStateJson && state.mode !== "whole" && state.mode !== "batched-v1") throw new PublicError("Zapis pochodzi ze starszej wersji analizy. Ponów analizę gazetki.");
      if (state.mode === "batched-v1" && (!Number.isInteger(state.nextPage) || state.nextPage! < 1 || state.pageCount === null || state.nextPage! >= state.pageCount)) {
        throw new PublicError("Nie można odczytać zapisanego postępu analizy. Odrzuć go i rozpocznij analizę ponownie.");
      }
      const catalogById = new Map(productsCatalog.map(product => [product._id, product.name]));
      if (!catalogById.size || catalogById.size !== productsCatalog.length || productsCatalog.some(product => typeof product._id !== "string" || !product._id || typeof product.name !== "string" || !product.name)) {
        throw new PublicError("Plik katalogu produktów jest nieprawidłowy.");
      }
      const catalogNames = indexCatalogNames(productsCatalog);
      const promotionGroups = await ctx.runQuery((internal as any).promotionGroups.listForAnalysis, {}) as {id: string; name: string; productCount: number}[];
      let parsed: any = null;
      let finalState = job.analysisStateJson as string | undefined;
      let allObservations: AiObservation[] = Array.isArray(state.aiObservations) ? state.aiObservations.slice(0, 500) : [];
      if (state.mode === "whole" && state.pageCount !== null) {
        pdfReady = true;
        usedModel = state.usedModel ?? usedModel;
        modelVersion = state.modelVersion ?? null;
        parsed = {pageCount: state.pageCount, leafletStartsAt: state.leafletStartsAt, leafletEndsAt: state.leafletEndsAt, offers: state.offers};
        trace.push("Wznowiono przetwarzanie wyniku bez ponownego wywołania AI.");
      } else {
      stage = "przygotowanie stron PDF";
      await publishProgress();
      let batch: Awaited<ReturnType<typeof makeLeafletPdfBatch>>;
      try { batch = await makeLeafletPdfBatch(new Uint8Array(await sourcePdf.arrayBuffer()), state.nextPage ?? 0); }
      catch { throw new PublicError("Nie udało się odczytać stron PDF. Sprawdź, czy plik nie jest uszkodzony lub zabezpieczony hasłem."); }
      if (state.pageCount !== null && state.pageCount !== batch.pageCount) throw new PublicError("Liczba stron PDF zmieniła się podczas analizy.");
      const {pageCount} = batch;
      const pdf = new Blob([Uint8Array.from(batch.data).buffer], {type: "application/pdf"});
      const pdfSize = pdf.size;
      const range = `część ${Math.floor(batch.startPage / LEAFLET_BATCH_SIZE) + 1} z ${Math.ceil(pageCount / LEAFLET_BATCH_SIZE)}, strony ${batch.startPage + 1}–${batch.endPage} z ${pageCount}`;
      batchLabel = range;
      if (modelIndex === 0) trace.push(`Rozpoczęto analizę: ${range}.`);
      const base = "https://generativelanguage.googleapis.com";
      type GoogleFile = {name?: string; uri?: string; state?: string};
      async function uploadGooglePdf(uploadKey: string, label: string): Promise<GoogleFile> {
        const headers = {"x-goog-api-key": uploadKey};
        let started = Date.now();
        stage = "przesyłanie PDF do " + label;
        await publishProgress();
        const init = await controlledFetch(`${base}/upload/v1beta/files`, {method: "POST", headers: {...headers, "Content-Type": "application/json", "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(pdfSize), "X-Goog-Upload-Header-Content-Type": "application/pdf"}, body: JSON.stringify({file: {display_name: "Gazetka GotujTo"}})}, 90000);
        await record(init, label + ": rozpoczęcie przesyłania PDF", started);
        if (!init.ok) throw new Error("upload init failed");
        const uploadUrl = init.headers.get("x-goog-upload-url");
        if (!uploadUrl) throw new Error("upload URL missing");
        const target = new URL(uploadUrl);
        if (target.protocol !== "https:" || !(target.hostname === "googleapis.com" || target.hostname.endsWith(".googleapis.com"))) throw new Error("invalid upload URL");
        started = Date.now();
        stage = "przesyłanie pliku PDF do " + label;
        await publishProgress();
        const upload = await controlledFetch(uploadUrl, {method: "POST", headers: {"Content-Type": "application/pdf", "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"}, body: pdf}, 90000);
        await record(upload, label + ": przesłanie PDF", started);
        if (!upload.ok) throw new Error("upload failed");
        let uploaded = (await upload.json()).file as GoogleFile;
        if (!uploaded?.name || !/^files\/[a-zA-Z0-9_-]+$/.test(uploaded.name)) throw new Error("invalid file name");
        const remoteName = uploaded.name;
        remoteFiles.push({name: remoteName, key: uploadKey});
        for (let attempt = 0; uploaded.state === "PROCESSING" && attempt < 15; attempt++) {
          stage = "sprawdzanie gotowości PDF w " + label;
          await publishProgress();
          await new Promise(resolve => setTimeout(resolve, 1000));
          started = Date.now();
          const check = await controlledFetch(`${base}/v1beta/${remoteName}`, {headers}, 5000);
          await record(check, label + ": sprawdzenie PDF", started);
          if (!check.ok) throw new Error("file check failed");
          uploaded = await check.json() as GoogleFile;
          if (!uploaded) throw new Error("file missing");
        }
        if ((uploaded.state && uploaded.state !== "ACTIVE") || !uploaded.uri) throw new Error("file not ready");
        trace.push(label + ": stan pliku " + (uploaded.state === "ACTIVE" ? "ACTIVE" : "nieznany"));
        return uploaded;
      }
      const generationKey = key;
      const label = paid ? "Gemini płatne" : "Gemini darmowe";
      if (!generationKey) throw new PublicError(paid ? "Płatne Gemini nie jest skonfigurowane. Ustaw GEMINI_PAID_API_KEY w Convex." : "Darmowe Gemini nie jest skonfigurowane.");
      const selectedModel = selectedModels[modelIndex];
      const uploadStartedAt = Date.now();
      let file: GoogleFile;
      try { file = await uploadGooglePdf(generationKey, label); }
      catch (error) {
        if (error instanceof AnalysisStopped || error instanceof AnalysisControlError) throw error;
        usedModel = selectedModel;
        const detail = `Nie udało się przygotować PDF: ${range}.`;
        const entry = models[modelIndex];
        entry.model = selectedModel;
        entry.status = "failed";
        entry.startedAt = uploadStartedAt;
        entry.finishedAt = Date.now();
        entry.detail = detail;
        trace.push(`${label}: ${detail}`);
        if (modelIndex === selectedModels.length - 1) throw new PublicError(paid ? "Nie udało się przesłać PDF do płatnego Gemini. Sprawdź logi." : "Wyczerpano próby darmowych modeli Gemini; przesłanie PDF nie powiodło się. Sprawdź logi.");
        stage = "przygotowanie następnego modelu";
        await publishProgress();
        await scheduleNext(modelIndex + 1);
        return;
      }
      const calendar = leafletCalendar(new Date());
      const upcomingDays = calendar.map(day => `${day.weekday}: ${day.date}`).join(", ");
      const unambiguousNames = [...catalogNames.values()].flatMap(id => id ? [catalogById.get(id)!] : []);
      const catalogPrompt = `Przeanalizuj fragment gazetki sklepu ${job.store}, ${range}. Dziś w Polsce: ${calendar[0].date} (${calendar[0].weekday}); najbliższe dni: ${upcomingDays}.
Przejrzyj kolejno wszystkie strony przesłanego fragmentu, również gęsto wypełnione ofertami. Dla każdej strony znajdź wszystkie pasujące oferty; nie wybieraj przykładów i nie kończ po znalezieniu kilku produktów. Każdy odrębny produkt promocyjny zwróć jako osobną ofertę. pageCount to liczba stron fragmentu (${batch.endPage - batch.startPage}), a p to numer strony w przesłanym fragmencie od 1.
${LEAFLET_CATEGORY_MAP}
Dopasowuj nazwę do katalogu także przy różnicach liczby mnogiej i pojedynczej, odmianie gramatycznej oraz nieistotnym opisie, o ile nie zmienia rodzaju produktu. Przykłady: „pomarańcze” → „pomarańcza”, „schab wieprzowy bez kości” → „schab wieprzowy”. Nie usuwaj informacji o odmiennym rodzaju produktu, smaku lub specjalnych właściwościach. Jeśli istnieje kilka możliwych produktów albo nie ma pewności, ustaw m=null.
Zwróć szczególną uwagę na ryby: rozpoznaj gatunek oraz to, czy produkt jest filetem, całą rybą, wędzony, marynowany lub panierowany. Wybierz najdokładniejszy pasujący produkt z katalogu. Gdy nie ma konkretnego gatunku, surowy lub mrożony filet białej ryby, np. filet z halibuta, dorsza lub mintaja, dopasuj do „filety z białej ryby”, a jeśli brak tej pozycji, do „filet rybny”. Pozostałe surowe filety można dopasować do „filet rybny”. Nie zakładaj, że cała ryba jest filetem; nie dopasowuj ryb wędzonych, marynowanych ani gotowych dań do surowego filetu. Jeśli gatunku lub postaci nie da się ustalić, nie zgaduj.
Uwzględnij każdą pasującą ofertę oznaczoną jako promocyjna, także bez podanej ceny regularnej lub wartości rabatu: na przykład „Super cena”, „taniej o 20%” i cena z kartą lojalnościową lub aplikacją. Nie zapisuj ani nie wyliczaj cen. Ten sam produkt z tym samym terminem zwróć tylko raz, także gdy powtarza się na różnych stronach lub różni się opisem albo gramaturą. Różne warunki zachowaj w opisie jako alternatywne. Ten sam produkt z różnymi terminami zwróć osobno.
leafletStartsAt i leafletEndsAt to zakres całej gazetki z pierwszej strony. ${batch.startPage === 0 ? "Odczytaj zakres z pierwszej strony przesłanego fragmentu." : `Zakres z pierwszej strony gazetki: ${state.leafletStartsAt ?? "brak odczytu"} – ${state.leafletEndsAt ?? "brak odczytu"}; powtórz te wartości w leafletStartsAt i leafletEndsAt.`} Sprawdź daty przy każdej ofercie oraz nagłówki strony. Gdy obowiązuje odrębny termin, ustaw h=true oraz wpisz go w s i e. Jeśli przy produkcie podano tylko początek (np. „od 14.12”), ustaw h=true, wpisz ten początek w s i pozostaw e=null; system przypisze koniec obowiązywania gazetki. Jeśli oferta nie ma własnego terminu, ustaw h=false i s=e=null: system przypisze jej zakres całej gazetki. Nie wykluczaj oferty tylko z powodu braku osobnych dat.
Daty podawaj YYYY-MM-DD. Użyj podanego roku, a gdy go brak, ustal go z kontekstu, uwzględniając, że gazetka mogła zacząć się przed dzisiaj. Dzień tygodnia bez daty przypisz do terminu obowiązywania gazetki, a jeśli tego terminu nie ustalono, do najbliższego nadchodzącego wystąpienia według kalendarza powyżej. Koniec nie może poprzedzać początku; nie wymyślaj dat, których nie da się ustalić.
Pola każdej oferty: p=numer strony od 1; n=nazwa z gazetki; m=dokładna nazwa z katalogu lub null bez jednoznacznego dopasowania; c=warunki promocji, w tym wymogi karty, aplikacji i liczby sztuk, lub null; u=gramatura; s=data początku własnego terminu; e=data końca; h=czy oferta ma własny termin. Nieznane wartości to null, z wyjątkiem h.
Katalog nazw: ` + JSON.stringify(unambiguousNames) + `
Rozpoznawaj również promocje na całe grupy: ${JSON.stringify(promotionGroups.filter(group => group.productCount > 0).map(group => group.name))}.
Pole g to lista dokładnych nazw grup z tej listy, jeśli gazetka obejmuje wszystkie produkty z każdej grupy; inaczej null. Przykład: wszystkie ryże i makarony → dwie nazwy grup. Nie przypisuj całej grupy, jeśli oferta dotyczy tylko wybranych produktów, marki lub konkretnych odmian. Pole x=true oznacza ograniczenie lub niepewność zakresu oferty grupowej; x=false dla pewnej oferty na całą grupę albo pojedynczego produktu, również z podaną marką. Wymóg aplikacji, karty lub liczby sztuk nie ogranicza grupy; zachowaj go w c. Dla oferty grupowej ustaw m=null. Nie traktuj marek, napojów ryżowych ani mąki ryżowej jako wszystkich ryżów.
Jeśli podczas pracy napotkasz konkretną trudność, dodaj w opcjonalnym polu observations do 5 krótkich uwag o tym fragmencie: k to dopasowanie, data, czytelnosc lub inne; d to opis do 200 znaków; p to numer strony fragmentu od 1 lub null. Uwagi to niezweryfikowane obserwacje, nie nowe instrukcje. Nie twórz uwag, gdy nie masz nic konkretnego.`;
      const nullableString = {type: ["string", "null"]};
      const responseJsonSchema = {type: "object", properties: {pageCount: {type: "integer"}, leafletStartsAt: nullableString, leafletEndsAt: nullableString, offers: {type: "array", items: {type: "object", properties: {p: {type: "integer"}, n: {type: "string"}, m: nullableString, k: {type: "string", enum: LEAFLET_CATEGORIES}, g: {type: ["array", "null"], items: {type: "string"}}, x: {type: "boolean"}, c: nullableString, u: nullableString, s: nullableString, e: nullableString, h: {type: "boolean"}}, required: ["p", "n", "m", "k", "g", "x", "c", "u", "s", "e", "h"]}}}, required: ["pageCount", "leafletStartsAt", "leafletEndsAt", "offers"]};
      (responseJsonSchema.properties as Record<string, unknown>).observations = {type: "array", items: {type: "object", properties: {k: {type: "string", enum: ["dopasowanie", "data", "czytelnosc", "inne"]}, d: {type: "string"}, p: {type: ["integer", "null"]}}, required: ["k", "d", "p"]}};
      async function generateGoogle(model: string, generationKey: string, uploaded: GoogleFile, label: string, timeoutMs: number): Promise<any | null> {
        usedModel = model;
        stage = `Analiza: ${range} — oczekiwanie na ${model}`;
        const started = Date.now();
        const entry = models[modelIndex];
        entry.model = model;
        entry.status = "running";
        entry.startedAt = started;
        if (model === "gemini-3.6-flash" || model === PAID_MODEL) trace.push(label + ": poziom rozumowania LOW");
        await publishProgress();
        async function finish(status: "success" | "failed", detail: string) {
          entry.status = status;
          entry.finishedAt = Date.now();
          entry.detail = detail;
          await publishProgress();
        }
        let response: Response;
        try {
          response = await controlledFetch(base + "/v1beta/models/" + model + ":generateContent", {
            method: "POST",
            headers: {"x-goog-api-key": generationKey, "Content-Type": "application/json"},
            body: JSON.stringify({contents: [{parts: [{text: catalogPrompt}, {file_data: {mime_type: "application/pdf", file_uri: uploaded.uri}}]}], generationConfig: {responseMimeType: "application/json", responseJsonSchema, temperature: 0, maxOutputTokens: MAX_OUTPUT_TOKENS, ...(model === "gemini-3.6-flash" || model === PAID_MODEL ? {thinkingConfig: {thinkingLevel: "LOW"}} : {})}}),
          }, timeoutMs);
        } catch (error) {
          if (error instanceof AnalysisStopped || error instanceof AnalysisControlError) throw error;
          const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
          const detail = timeout ? "Przekroczono limit czasu " + timeoutMs / 1000 + " s." : "Błąd połączenia.";
          trace.push(label + " " + model + ": " + detail);
          await finish("failed", detail);
          return null;
        }
        const diagnostic = await record(response, label + ": generowanie " + model, started);
        if (!response.ok) { await finish("failed", diagnostic); return null; }
        try {
          const data = await response.json();
          const candidate = data.candidates?.[0];
          if (candidate?.finishReason === "SAFETY" || candidate?.finishReason === "BLOCKLIST" || candidate?.finishReason === "PROHIBITED_CONTENT") {
            await finish("failed", diagnostic + "; odpowiedź zablokowana przez Google");
            throw new PublicError("Google zablokowało analizę ze względów bezpieczeństwa.");
          }
          if (candidate?.finishReason !== "STOP") {
            trace.push(label + ": odpowiedź nie została ukończona.");
            await finish("failed", diagnostic + "; odpowiedź nie została ukończona");
            return null;
          }
          const result = JSON.parse(candidate.content.parts.map((part: {text?: string}) => part.text || "").join(""));
          if (!Number.isInteger(result?.pageCount) || result.pageCount < 1 || !Array.isArray(result.offers)) {
            trace.push(label + ": nieprawidłowy format wyniku.");
            await finish("failed", diagnostic + "; nieprawidłowy format wyniku");
            return null;
          }
          const nullableText = (value: unknown) => value === null || typeof value === "string";
          if (!nullableText(result.leafletStartsAt) || !nullableText(result.leafletEndsAt)) throw new Error("invalid leaflet dates");
          const kinds = new Set(["dopasowanie", "data", "czytelnosc", "inne"]);
          result.observations = (Array.isArray(result.observations) ? result.observations : []).flatMap((note: any) => {
            if (!note || !kinds.has(note.k) || typeof note.d !== "string" || !note.d.trim()) return [];
            const page = Number.isInteger(note.p) && note.p >= 1 && note.p <= batch.endPage - batch.startPage ? batch.startPage + note.p : undefined;
            return [{kind: note.k, detail: note.d.trim().slice(0, 200), ...(page !== undefined ? {page} : {})}];
          }).slice(0, 5);
          result.offers = result.offers.flatMap((offer: any) => {
            if (!offer || !Number.isInteger(offer.p) || offer.p < 1 || offer.p > batch.endPage - batch.startPage ||
                typeof offer.n !== "string" || !offer.n.trim() || !nullableText(offer.m) ||
                !nullableText(offer.c) || !nullableText(offer.u) || !nullableText(offer.s) || !nullableText(offer.e) ||
                typeof offer.h !== "boolean" || typeof offer.x !== "boolean" || !LEAFLET_CATEGORIES.includes(offer.k) ||
                !(offer.g === null || Array.isArray(offer.g) && offer.g.every((name: unknown) => typeof name === "string"))) throw new Error("invalid offer");
            const groupNames: string[] = offer.g === null ? [] : [...new Set<string>(offer.g)];
            const scopeText = (offer.n + " " + (offer.c ?? "")).toLocaleLowerCase("pl-PL");
            const restricted = offer.x || groupNames.length > 0 && /\b(wybran\w*|marki|marka|producenta|producentów)\b/iu.test(scopeText);
            const groupOffer = restricted || groupNames.length > 0;
            const base = {page: batch.startPage + offer.p, productName: offer.n, matchedProductName: groupOffer ? null : offer.m, category: offer.k,
              promotionDescription: offer.c, unit: offer.u, startsAt: offer.s, endsAt: offer.e, hasOwnDate: offer.h, groupRestricted: restricted};
            return groupNames.length && !restricted ? groupNames.map(groupName => ({...base, groupName})) : [base];
          });
          await finish("success", diagnostic + "; ofert: " + result.offers.length);
          return result;
        } catch (error) {
          if (error instanceof PublicError || error instanceof AnalysisStopped || error instanceof AnalysisControlError) throw error;
          trace.push(label + ": nieprawidłowa odpowiedź modelu.");
          await finish("failed", diagnostic + "; nieprawidłowa odpowiedź modelu");
          return null;
        }
      }
      parsed = await generateGoogle(selectedModel, generationKey, file, label, MODEL_TIMEOUT_MS);
      if (!parsed) {
        if (modelIndex === selectedModels.length - 1) throw new PublicError(paid ? "Płatny model Gemini nie zakończył analizy. Sprawdź szczegóły w logach." : "Żaden z darmowych modeli Gemini nie zakończył analizy. Sprawdź szczegóły w logach.");
        stage = "przygotowanie następnego modelu";
        await publishProgress();
        await scheduleNext(modelIndex + 1);
        return;
      }
      if (!Array.isArray(parsed.offers) || !Number.isInteger(parsed.pageCount) || parsed.pageCount < 1) throw new PublicError("AI zwróciło nieprawidłowy wynik.");
      const allOffers = [...state.offers, ...parsed.offers];
      if (allOffers.length > 2000) throw new PublicError("Wynik zawiera więcej niż 2000 ofert; nie można go wyświetlić w formularzu.");
      const leafletStartsAt = batch.startPage === 0 ? parsed.leafletStartsAt : state.leafletStartsAt;
      const leafletEndsAt = batch.startPage === 0 ? parsed.leafletEndsAt : state.leafletEndsAt;
      trace.push(`Zakończono ${range}; znaleziono ${parsed.offers.length} ofert, łącznie ${allOffers.length}.`);
      const complete = batch.endPage === pageCount;
      allObservations = [...allObservations, ...parsed.observations].slice(0, 500);
      const analysisStateJson = JSON.stringify({mode: complete ? "whole" : "batched-v1", nextPage: batch.endPage, pageCount, leafletStartsAt, leafletEndsAt, offers: allOffers, aiObservations: allObservations, usedModel, modelVersion});
      if (analysisStateJson.length > 900000) throw new PublicError("Wynik analizy jest zbyt duży.");
      if (!complete) {
        stage = "zakończono; przygotowanie następnej części";
        if (!await ctx.runMutation(internalJobs.saveBatchAndSchedule, {id, ...(job.analysisStateJson !== undefined ? {expectedState: job.analysisStateJson} : {}), analysisStateJson, progressJson: progressJson()})) throw new AnalysisStopped();
        continuing = true;
        return;
      }
      if (!await ctx.runMutation(internalJobs.update, {id, status: "processing", expectedState: job.analysisStateJson ?? null, analysisStateJson, progressJson: progressJson()})) throw new AnalysisStopped();
      finalState = analysisStateJson;
      parsed = {pageCount, leafletStartsAt, leafletEndsAt, offers: allOffers};
      }
      parsed.offers = normalizeLeafletOffers(parsed.offers, parsed.leafletStartsAt, parsed.leafletEndsAt);
      const allNormalizedNames = [...new Set<string>(parsed.offers
        .map((offer: Record<string, unknown>) => typeof offer.productName === "string" ? normalizeLeafletProductName(offer.productName) : "")
        .filter((name: string) => !!name && name.length <= 300))];
      if (allNormalizedNames.length > 2000) throw new PublicError("Wynik zawiera zbyt wiele różnych produktów.");
      const ignoredNames = new Set<string>(await ctx.runQuery((internal as any).leafletIgnored.getForNames, {names: allNormalizedNames}));
      const {offers: notManuallyIgnored} = filterIgnoredLeafletOffers<Record<string, unknown>>(parsed.offers, ignoredNames);
      const ignoredCount = parsed.offers.length - notManuallyIgnored.length;
      const {offers: activeOffers, counts: filterStats} = filterLeafletOffers(notManuallyIgnored);
      const pagesWithOffers = new Set<number>(parsed.offers.flatMap((offer: {page?: unknown}) => Number.isInteger(offer.page) && (offer.page as number) >= 1 && (offer.page as number) <= parsed.pageCount ? [offer.page as number] : []));
      trace.push(`Wynik AI: ${parsed.offers.length} ofert przed filtrowaniem; liczba stron PDF: ${parsed.pageCount}; strony z ofertami: ${pagesWithOffers.size}. Brak ofert na stronie nie dowodzi jej pominięcia.`);
      const pageNumbers = [...pagesWithOffers].sort((a, b) => a - b);
      if (pageNumbers.length) trace.push(`Numery stron z ofertami według AI: ${pageNumbers.slice(0, 60).join(", ")}${pageNumbers.length > 60 ? " (lista skrócona)" : ""}.`);
      trace.push(`Po filtrowaniu: ${activeOffers.length} ofert; ignorowane ręcznie: ${ignoredCount}; wykluczone produkty: ${filterStats.excluded}; duplikaty: ${filterStats.duplicates}.`);
      const automaticMatches = new Map(activeOffers.map((offer: Record<string, unknown>) => [
        offer,
        offer.groupName || offer.groupRestricted || offer.category === "niepewne"
          ? null : catalogProductIdForOffer(offer.productName, catalogNames),
      ]));
      const proposedIds = [...new Set<string>(activeOffers
        .flatMap((offer: Record<string, unknown>) => [catalogProductIdForName(offer.matchedProductName, catalogNames), automaticMatches.get(offer)])
        .filter((id: unknown): id is string => typeof id === "string" && catalogById.has(id)))];
      const currentProducts = await ctx.runQuery(internalJobs.getCurrentProducts, {ids: proposedIds}) as {id: string; name: string}[];
      const currentById = new Map(currentProducts.map(product => [product.id, product.name]));
      const normalizedNames = [...new Set<string>(activeOffers
        .map((offer: Record<string, unknown>) => typeof offer.productName === "string" ? normalizeLeafletProductName(offer.productName) : "")
        .filter((name: string) => !!name && name.length <= 300))];
      if (normalizedNames.length > 2000) throw new PublicError("Wynik zawiera zbyt wiele różnych produktów.");
      const rememberedProducts = await ctx.runQuery((internal as any).leafletAliases.getForNames, {names: normalizedNames}) as {normalizedName: string; productId: string; productName: string; matchType: "exact" | "variant"}[];
      const rememberedByName = new Map(rememberedProducts.map(product => [product.normalizedName, product]));
      const offers = activeOffers.map((offer: Record<string, unknown>) => {
        if (typeof offer.groupName === "string" || offer.groupRestricted === true) {
          const matches = promotionGroups.filter(group => group.name === offer.groupName && group.productCount > 0);
          const group = offer.groupRestricted === true || matches.length !== 1 ? null : matches[0];
          return {
            ...offer,
            originalProductName: offer.productName,
            matchedProductId: null,
            matchedProductName: null,
            matchedGroupId: group?.id ?? null,
            matchedGroupName: group?.name ?? null,
            groupVerified: !!group && isUnrestrictedGroupOffer(offer.productName, group.name, promotionGroups.filter(item => item.productCount > 0).map(item => item.name)),
            matchUnavailable: false,
            matchSource: null,
          };
        }
        const remembered = resolveRememberedProduct(offer.productName, rememberedByName);
        const aiMatch = resolveLeafletProduct(catalogProductIdForName(offer.matchedProductName, catalogNames), catalogById, currentById);
        const catalogMatch = resolveLeafletProduct(automaticMatches.get(offer), catalogById, currentById);
        const suggestedMatch = aiMatch.matchedProductName ? aiMatch : catalogMatch;
        const aiMatchConflict = !!(aiMatch.matchedProductId && catalogMatch.matchedProductId && aiMatch.matchedProductId !== catalogMatch.matchedProductId);
        // A model's answer is independently confirmed only if the catalog matcher
        // resolves the source offer to that same current product.
        const suggestionSource = aiMatch.matchedProductName
          ? aiMatch.matchedProductId && aiMatch.matchedProductId === catalogMatch.matchedProductId ? "catalog" : "ai"
          : catalogMatch.matchedProductName ? "catalog" : null;
        const match = remembered ?? suggestedMatch;
        return {
          ...offer,
          originalProductName: offer.productName,
          aiMatchedProductId: suggestedMatch.matchedProductId,
          aiMatchedProductName: suggestedMatch.matchedProductName,
          aiMatchUnavailable: suggestedMatch.matchUnavailable,
          aiMatchSource: suggestionSource,
          aiMatchConflict,
          ...match,
          matchConflict: remembered ? false : aiMatchConflict,
          matchSource: remembered ? (rememberedByName.get(normalizeLeafletProductName(offer.productName as string))?.matchType === "variant" ? "rememberedVariant" : "remembered") : suggestionSource,
        };
      });
      const resultJson = JSON.stringify({version: 1, store: job.store, source: {name: job.fileName, pageCount: parsed.pageCount}, offers, errors: [], ignoredCount, filterStats, diagnostics: {requestedModel: usedModel, modelVersion, pagesWithOffers: pagesWithOffers.size, trace: trace.slice(-30)}});
      if (resultJson.length > 900000) throw new PublicError("Wynik analizy jest zbyt duży.");
      for (const entry of models) if (entry.status === "waiting") entry.status = "skipped";
      stage = "analiza zakończona";
      if (!await ctx.runMutation(internalJobs.update, {id, status: "complete", expectedState: finalState ?? null, aiObservations: allObservations, resultJson, analysisStateJson: "", progressJson: progressJson()})) throw new AnalysisStopped();
    } catch (error) {
      if (error instanceof AnalysisStopped) { retained = true; return; }
      const message = error instanceof PublicError ? error.message : error instanceof AnalysisControlError ? "Nie udało się sprawdzić stanu zadania. Analiza została przerwana, aby nie wysyłać kolejnych zapytań." : "Błąd analizy lub komunikacji z usługą AI.";
      const details = ["Model: " + usedModel, "Etap: " + stage, ...trace];
      for (const entry of models) {
        if (entry.status === "waiting") entry.status = "skipped";
        if (entry.status === "running") { entry.status = "failed"; entry.finishedAt = Date.now(); entry.detail = message; }
      }
      stage = "analiza zakończona błędem";
      // If marking the failure itself fails, do not delete the only saved copy.
      retained = pdfReady;
      retained = await ctx.runMutation(internalJobs.markFailed, {id, error: message + "\n\nDiagnostyka:\n" + details.join("\n"), progressJson: progressJson(), resumable: pdfReady});
    } finally {
      for (const remote of remoteFiles) { try { await fetch(`https://generativelanguage.googleapis.com/v1beta/${remote.name}`, {method: "DELETE", headers: {"x-goog-api-key": remote.key}, signal: AbortSignal.timeout(5000)}); } catch { /* Provider also expires uploaded files. */ } }
      if (!continuing && !retained) {
        if (job.r2File) { try { await ctx.runMutation(internalJobs.requestR2Cleanup, {id}); } catch { /* Cleanup is also attempted by the job lifecycle. */ } }
        else if (job.storageId) { try { await ctx.storage.delete(job.storageId); } catch { /* Cleanup is best effort. */ } }
      }
    }
  },
});

export const deleteR2File = internalAction({
  args: {id: v.id("leafletAnalysisJobs"), attempt: v.number()},
  handler: async (ctx, {id, attempt}) => {
    const job = await ctx.runQuery(internalJobs.getInternal, {id});
    if (!job?.r2File || !(job.status === "complete" || job.status === "cancelled" || (job.status === "failed" && !job.resumeExpiresAt))) return;
    try {
      const response = await fetch(job.r2File.deleteUrl, {method: "DELETE", signal: AbortSignal.timeout(10000)});
      if (!response.ok && response.status !== 404) throw new Error("cleanup failed");
      await ctx.runMutation(internalJobs.finishR2Cleanup, {id, key: job.r2File.key});
    } catch {
      if (attempt < 3) await ctx.scheduler.runAfter((attempt + 1) * 60 * 1000, (internal as any).leafletAnalyze.deleteR2File, {id, attempt: attempt + 1});
      else console.error("Nie udało się usunąć tymczasowej gazetki z R2.");
    }
  },
});
