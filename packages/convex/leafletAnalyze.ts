"use node";

import {internalAction} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {leafletCalendar} from "./lib/leafletDates";
import {inspectGeminiResponse} from "./lib/leafletGeminiDiagnostics";
import {catalogProductIdForName, filterIgnoredLeafletOffers, indexCatalogNames, normalizeLeafletProductName, resolveLeafletProduct, resolveRememberedProduct} from "./lib/leafletProductMatch";
import {filterLeafletOffers} from "./lib/leafletOfferFilter";
import {normalizeLeafletOffers} from "./lib/leafletNormalization";
import {MAX_LEAFLET_BYTES} from "./lib/leafletLimits";
import {makeLeafletPdfBatch} from "./lib/leafletPdf";
import productsCatalog from "./products-catalog.json";

const internalJobs = (internal as any).leafletGemini;
const MAX_BYTES = MAX_LEAFLET_BYTES;
const LEAFLET_MODEL = "gemini-flash-lite-latest";
const GOOGLE_MODELS = [LEAFLET_MODEL, "gemini-3.1-flash-lite", "gemini-3.6-flash"];
const PAID_MODEL = "gemini-3.1-flash-lite";
const MODEL_TIMEOUT_MS = 240000;
const MAX_OUTPUT_TOKENS = 65536;
class PublicError extends Error {}

export const analyze = internalAction({
  args: {id: v.id("leafletAnalysisJobs"), modelIndex: v.optional(v.number())},
  handler: async (ctx, {id, modelIndex = 0}) => {
    // The job is fetched through an internal query; credentials are never sent to the browser.
    const job = await ctx.runQuery(internalJobs.getInternal, {id});
    if (!Number.isInteger(modelIndex) || modelIndex < 0 || modelIndex > 3 || !job || !["queued", "processing"].includes(job.status) || (modelIndex > 0 && job.status !== "processing")) return;
    const remoteFiles: {name: string; key: string}[] = [];
    const previous = job.status === "processing" && job.progressJson ? JSON.parse(job.progressJson) : null;
    const state: {nextPage: number; pageCount: number | null; leafletStartsAt: string | null; leafletEndsAt: string | null; offers: Record<string, unknown>[]; usedModel?: string; modelVersion?: string | null} = job.analysisStateJson ? JSON.parse(job.analysisStateJson) : {nextPage: 0, pageCount: null, leafletStartsAt: null, leafletEndsAt: null, offers: []};
    const trace: string[] = previous?.events ?? [];
    const models: {model: string; status: "waiting" | "running" | "success" | "failed" | "skipped"; startedAt: number | null; finishedAt: number | null; detail: string}[] = modelIndex > 0 && previous?.models ? previous.models : [...GOOGLE_MODELS, PAID_MODEL].map(model => ({model, status: "waiting", startedAt: null, finishedAt: null, detail: ""}));
    let modelVersion: string | null = null;
    let usedModel: string = LEAFLET_MODEL;
    let stage = "przygotowanie";
    let continuing = false;
    let batchReady = !!job.analysisStateJson;
    let retained = false;
    function progressJson() { return JSON.stringify({stage, models, events: trace.slice(-30)}); }
    async function publishProgress() { await ctx.runMutation(internalJobs.update, {id, status: "processing", progressJson: progressJson()}); }
    async function record(response: Response, label: string, started: number) {
      const diagnostic = await inspectGeminiResponse(response, label, Date.now() - started);
      trace.push(diagnostic.line);
      if (diagnostic.modelVersion) modelVersion = diagnostic.modelVersion;
      await publishProgress();
      return diagnostic.line;
    }
    const key = process.env.GEMINI_API_KEY;
    try {
      await publishProgress();
      const sourcePdf = await ctx.storage.get(job.storageId);
      if (!sourcePdf || sourcePdf.size < 5 || sourcePdf.size > MAX_BYTES) throw new PublicError("Plik PDF jest niedostępny lub przekracza 45 MiB.");
      const signature = new TextDecoder().decode(await sourcePdf.slice(0, 5).arrayBuffer());
      if (signature !== "%PDF-") throw new PublicError("Przesłany plik nie jest plikiem PDF.");
      const catalogById = new Map(productsCatalog.map(product => [product._id, product.name]));
      if (!catalogById.size || catalogById.size !== productsCatalog.length || productsCatalog.some(product => typeof product._id !== "string" || !product._id || typeof product.name !== "string" || !product.name)) {
        throw new PublicError("Plik katalogu produktów jest nieprawidłowy.");
      }
      const catalogNames = indexCatalogNames(productsCatalog);
      let parsed: any = null;
      if (state.pageCount !== null && state.nextPage === state.pageCount) {
        batchReady = true;
        usedModel = state.usedModel ?? usedModel;
        modelVersion = state.modelVersion ?? null;
        parsed = {pageCount: state.pageCount, leafletStartsAt: state.leafletStartsAt, leafletEndsAt: state.leafletEndsAt, offers: state.offers};
        trace.push("Wznowiono przetwarzanie ukończonych partii bez ponownego wywołania AI.");
      } else {
      stage = "przygotowanie stron PDF";
      await publishProgress();
      let batch: Awaited<ReturnType<typeof makeLeafletPdfBatch>>;
      try { batch = await makeLeafletPdfBatch(new Uint8Array(await sourcePdf.arrayBuffer()), state.nextPage); }
      catch { throw new PublicError("Nie udało się odczytać stron PDF. Sprawdź, czy plik nie jest uszkodzony lub zabezpieczony hasłem."); }
      if (state.pageCount !== null && state.pageCount !== batch.pageCount) throw new PublicError("Liczba stron PDF zmieniła się podczas analizy.");
      batchReady = true;
      const pdf = new Blob([Uint8Array.from(batch.data).buffer], {type: "application/pdf"});
      const pdfSize = pdf.size;
      const range = `strony ${batch.startPage + 1}–${batch.endPage} z ${batch.pageCount}`;
      if (modelIndex === 0) trace.push(`Rozpoczęto analizę: ${range}.`);
      const base = "https://generativelanguage.googleapis.com";
      type GoogleFile = {name?: string; uri?: string; state?: string};
      async function uploadGooglePdf(uploadKey: string, label: string): Promise<GoogleFile> {
        const headers = {"x-goog-api-key": uploadKey};
        let started = Date.now();
        stage = "przesyłanie PDF do " + label;
        await publishProgress();
        const init = await fetch(`${base}/upload/v1beta/files`, {method: "POST", headers: {...headers, "Content-Type": "application/json", "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(pdfSize), "X-Goog-Upload-Header-Content-Type": "application/pdf"}, body: JSON.stringify({file: {display_name: "Gazetka GotujTo"}}), signal: AbortSignal.timeout(90000)});
        await record(init, label + ": rozpoczęcie przesyłania PDF", started);
        if (!init.ok) throw new Error("upload init failed");
        const uploadUrl = init.headers.get("x-goog-upload-url");
        if (!uploadUrl) throw new Error("upload URL missing");
        const target = new URL(uploadUrl);
        if (target.protocol !== "https:" || !(target.hostname === "googleapis.com" || target.hostname.endsWith(".googleapis.com"))) throw new Error("invalid upload URL");
        started = Date.now();
        stage = "przesyłanie pliku PDF do " + label;
        await publishProgress();
        const upload = await fetch(uploadUrl, {method: "POST", headers: {"Content-Type": "application/pdf", "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"}, body: pdf, signal: AbortSignal.timeout(90000)});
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
          const check = await fetch(`${base}/v1beta/${remoteName}`, {headers, signal: AbortSignal.timeout(5000)});
          await record(check, label + ": sprawdzenie PDF", started);
          if (!check.ok) throw new Error("file check failed");
          uploaded = await check.json() as GoogleFile;
          if (!uploaded) throw new Error("file missing");
        }
        if ((uploaded.state && uploaded.state !== "ACTIVE") || !uploaded.uri) throw new Error("file not ready");
        trace.push(label + ": stan pliku " + (uploaded.state === "ACTIVE" ? "ACTIVE" : "nieznany"));
        return uploaded;
      }
      const paidKey = process.env.GEMINI_PAID_API_KEY;
      const generationKey = modelIndex === 3 ? paidKey : key;
      const label = modelIndex === 3 ? "Gemini płatne" : "Gemini darmowe";
      if (!generationKey) throw new PublicError(modelIndex === 3 ? "Darmowa analiza Gemini nie powiodła się. Płatny model nie jest skonfigurowany." : "Darmowe Gemini nie jest skonfigurowane.");
      if (modelIndex === 3 && paidKey === key) throw new PublicError("Płatny model wymaga osobnego klucza z projektu płatnego Gemini.");
      const selectedModel = modelIndex === 3 ? PAID_MODEL : GOOGLE_MODELS[modelIndex];
      const uploadStartedAt = Date.now();
      let file: GoogleFile;
      try { file = await uploadGooglePdf(generationKey, label); }
      catch {
        usedModel = selectedModel;
        const detail = `Nie udało się przygotować PDF: ${range}.`;
        const entry = models[modelIndex];
        entry.model = selectedModel;
        entry.status = "failed";
        entry.startedAt = uploadStartedAt;
        entry.finishedAt = Date.now();
        entry.detail = detail;
        trace.push(`${label}: ${detail}`);
        if (modelIndex === 3) throw new PublicError("Wyczerpano próby analizy Gemini; ostatnia próba przygotowania PDF nie powiodła się. Sprawdź szczegóły w logach.");
        stage = "przygotowanie następnego modelu";
        await publishProgress();
        await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: modelIndex + 1});
        continuing = true;
        return;
      }
      const calendar = leafletCalendar(new Date());
      const upcomingDays = calendar.map(day => `${day.weekday}: ${day.date}`).join(", ");
      const unambiguousNames = [...catalogNames.values()].flatMap(id => id ? [catalogById.get(id)!] : []);
      const catalogPrompt = `Przeanalizuj fragment gazetki sklepu ${job.store}, oryginalne ${range}. Dziś w Polsce: ${calendar[0].date} (${calendar[0].weekday}); najbliższe dni: ${upcomingDays}.
Przejrzyj kolejno wszystkie strony tego fragmentu, również gęsto wypełnione ofertami. Dla każdej strony znajdź wszystkie pasujące oferty; nie wybieraj przykładów i nie kończ po znalezieniu kilku produktów. Każdy odrębny produkt promocyjny zwróć jako osobną ofertę. pageCount to liczba stron przesłanego fragmentu (${batch.endPage - batch.startPage}), a p to numer strony w tym fragmencie od 1.
Wybieraj spożywcze składniki posiłków. Pomiń alkohol; gotowe dania (w tym gotowe pierogi, krokiety, pizza, lasagne i zupki chińskie), pączki, gotowe ciasta (makowiec, sernik, babka, piernik, zawijaniec z orzechami), słodycze, batony, wafelki, chipsy i chrupki; chleb i bułki; jogurty i serki Danio; kawę, herbatę, colę, Sprite i Fantę; kosmetyki, środki higieny i czyszczące. Zwykłe składniki, np. mleko, masło, śmietana, sery do gotowania, mąka i konserwy, są dozwolone. Nie wykluczaj surowego składnika tylko dlatego, że służy do przygotowania dania, np. ciasta na pierogi.
Uwzględnij każdą pasującą ofertę oznaczoną jako promocyjna, także bez podanej ceny regularnej lub wartości rabatu: na przykład „Super cena”, „taniej o 20%” i cena z kartą lojalnościową lub aplikacją. Nie zapisuj ani nie wyliczaj cen. Powtórzoną ofertę tego samego produktu i warunków zwróć raz; zachowaj oferty różniące się warunkami lub terminem.
leafletStartsAt i leafletEndsAt to zakres całej gazetki z pierwszej strony. ${batch.startPage === 0 ? "Odczytaj zakres z pierwszej strony przesłanego fragmentu." : `Zakres z pierwszej strony gazetki: ${state.leafletStartsAt ?? "brak odczytu"} – ${state.leafletEndsAt ?? "brak odczytu"}; powtórz te wartości w leafletStartsAt i leafletEndsAt.`} Sprawdź daty przy każdej ofercie oraz nagłówki strony. Gdy obowiązuje odrębny termin, ustaw h=true oraz wpisz go w s i e. Jeśli oferta nie ma własnego terminu, ustaw h=false i s=e=null: system przypisze jej zakres całej gazetki. Nie wykluczaj oferty tylko z powodu braku osobnych dat.
Daty podawaj YYYY-MM-DD. Użyj podanego roku, a gdy go brak, ustal go z kontekstu, uwzględniając, że gazetka mogła zacząć się przed dzisiaj. Dzień tygodnia bez daty przypisz do terminu obowiązywania gazetki, a jeśli tego terminu nie ustalono, do najbliższego nadchodzącego wystąpienia według kalendarza powyżej. Koniec nie może poprzedzać początku; nie wymyślaj dat, których nie da się ustalić.
Pola każdej oferty: p=numer strony od 1; n=nazwa z gazetki; m=dokładna nazwa z katalogu lub null bez jednoznacznego dopasowania; c=warunki promocji, w tym wymogi karty, aplikacji i liczby sztuk, lub null; u=gramatura; s=data początku własnego terminu; e=data końca; h=czy oferta ma własny termin. Nieznane wartości to null, z wyjątkiem h.
Katalog nazw: ` + JSON.stringify(unambiguousNames);
      const nullableString = {type: ["string", "null"]};
      const responseJsonSchema = {type: "object", properties: {pageCount: {type: "integer"}, leafletStartsAt: nullableString, leafletEndsAt: nullableString, offers: {type: "array", items: {type: "object", properties: {p: {type: "integer"}, n: {type: "string"}, m: nullableString, c: nullableString, u: nullableString, s: nullableString, e: nullableString, h: {type: "boolean"}}, required: ["p", "n", "m", "c", "u", "s", "e", "h"]}}}, required: ["pageCount", "leafletStartsAt", "leafletEndsAt", "offers"]};
      async function generateGoogle(model: string, generationKey: string, uploaded: GoogleFile, label: string, timeoutMs: number): Promise<any | null> {
        usedModel = model;
        stage = `Analiza: ${range} — oczekiwanie na ${model}`;
        const started = Date.now();
        const entry = models[modelIndex];
        entry.model = model;
        entry.status = "running";
        entry.startedAt = started;
        if (model === "gemini-3.6-flash") trace.push(label + ": poziom rozumowania LOW");
        await publishProgress();
        async function finish(status: "success" | "failed", detail: string) {
          entry.status = status;
          entry.finishedAt = Date.now();
          entry.detail = detail;
          await publishProgress();
        }
        let response: Response;
        try {
          response = await fetch(base + "/v1beta/models/" + model + ":generateContent", {
            method: "POST",
            headers: {"x-goog-api-key": generationKey, "Content-Type": "application/json"},
            body: JSON.stringify({contents: [{parts: [{text: catalogPrompt}, {file_data: {mime_type: "application/pdf", file_uri: uploaded.uri}}]}], generationConfig: {responseMimeType: "application/json", responseJsonSchema, temperature: 0, maxOutputTokens: MAX_OUTPUT_TOKENS, ...(model === "gemini-3.6-flash" ? {thinkingConfig: {thinkingLevel: "LOW"}} : {})}}),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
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
          result.offers = result.offers.map((offer: any) => {
            if (!offer || !Number.isInteger(offer.p) || offer.p < 1 || offer.p > batch.endPage - batch.startPage ||
                typeof offer.n !== "string" || !offer.n.trim() || !nullableText(offer.m) ||
                !nullableText(offer.c) || !nullableText(offer.u) || !nullableText(offer.s) || !nullableText(offer.e) ||
                typeof offer.h !== "boolean") throw new Error("invalid offer");
            return {page: batch.startPage + offer.p, productName: offer.n, matchedProductName: offer.m,
              promotionDescription: offer.c, unit: offer.u, startsAt: offer.s, endsAt: offer.e, hasOwnDate: offer.h};
          });
          await finish("success", diagnostic + "; ofert: " + result.offers.length);
          return result;
        } catch (error) {
          if (error instanceof PublicError) throw error;
          trace.push(label + ": nieprawidłowa odpowiedź modelu.");
          await finish("failed", diagnostic + "; nieprawidłowa odpowiedź modelu");
          return null;
        }
      }
      parsed = await generateGoogle(selectedModel, generationKey, file, label, MODEL_TIMEOUT_MS);
      if (!parsed) {
        if (modelIndex === 3) throw new PublicError("Płatny model Gemini nie zakończył analizy. Sprawdź szczegóły w logach.");
        stage = "przygotowanie następnego modelu";
        await publishProgress();
        await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: modelIndex + 1});
        continuing = true;
        return;
      }
      if (!Array.isArray(parsed.offers) || !Number.isInteger(parsed.pageCount) || parsed.pageCount < 1) throw new PublicError("AI zwróciło nieprawidłowy wynik.");
      const allOffers = [...state.offers, ...parsed.offers];
      if (allOffers.length > 2000) throw new PublicError("Wynik zawiera więcej niż 2000 ofert; nie można go wyświetlić w formularzu.");
      const leafletStartsAt = batch.startPage === 0 ? parsed.leafletStartsAt : state.leafletStartsAt;
      const leafletEndsAt = batch.startPage === 0 ? parsed.leafletEndsAt : state.leafletEndsAt;
      trace.push(`Zakończono ${range}; znaleziono ${parsed.offers.length} ofert; łącznie ${allOffers.length}.`);
      const analysisStateJson = JSON.stringify({nextPage: batch.endPage, pageCount: batch.pageCount, leafletStartsAt, leafletEndsAt, offers: allOffers, usedModel, modelVersion});
      if (analysisStateJson.length > 900000) throw new PublicError("Wynik analizy jest zbyt duży.");
      await ctx.runMutation(internalJobs.update, {id, status: "processing", analysisStateJson, progressJson: progressJson()});
      if (batch.endPage < batch.pageCount) {
        stage = `Zakończono ${range}; przygotowanie kolejnej części`;
        await publishProgress();
        await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: 0});
        continuing = true;
        return;
      }
      parsed = {pageCount: batch.pageCount, leafletStartsAt, leafletEndsAt, offers: allOffers};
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
      const proposedIds = [...new Set<string>(activeOffers
        .map((offer: Record<string, unknown>) => catalogProductIdForName(offer.matchedProductName, catalogNames))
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
        const remembered = resolveRememberedProduct(offer.productName, rememberedByName);
        const aiMatch = resolveLeafletProduct(catalogProductIdForName(offer.matchedProductName, catalogNames), catalogById, currentById);
        const match = remembered ?? aiMatch;
        return {
          ...offer,
          originalProductName: offer.productName,
          aiMatchedProductId: aiMatch.matchedProductId,
          aiMatchedProductName: aiMatch.matchedProductName,
          aiMatchUnavailable: aiMatch.matchUnavailable,
          ...match,
          matchSource: remembered ? (rememberedByName.get(normalizeLeafletProductName(offer.productName as string))?.matchType === "variant" ? "rememberedVariant" : "remembered") : match.matchedProductName ? "ai" : null,
        };
      });
      const resultJson = JSON.stringify({version: 1, store: job.store, source: {name: job.fileName, pageCount: parsed.pageCount}, offers, errors: [], ignoredCount, filterStats, diagnostics: {requestedModel: usedModel, modelVersion, pagesWithOffers: pagesWithOffers.size, trace: trace.slice(-30)}});
      if (resultJson.length > 900000) throw new PublicError("Wynik analizy jest zbyt duży.");
      for (const entry of models) if (entry.status === "waiting") entry.status = "skipped";
      stage = "analiza zakończona";
      await ctx.runMutation(internalJobs.update, {id, status: "complete", resultJson, analysisStateJson: "", progressJson: progressJson()});
    } catch (error) {
      const message = error instanceof PublicError ? error.message : "Błąd analizy lub komunikacji z usługą AI.";
      const details = ["Model: " + usedModel, "Etap: " + stage, ...trace];
      for (const entry of models) {
        if (entry.status === "waiting") entry.status = "skipped";
        if (entry.status === "running") { entry.status = "failed"; entry.finishedAt = Date.now(); entry.detail = message; }
      }
      stage = "analiza zakończona błędem";
      // If marking the failure itself fails, do not delete the only saved copy.
      retained = batchReady;
      retained = await ctx.runMutation(internalJobs.markFailed, {id, error: message + "\n\nDiagnostyka:\n" + details.join("\n"), progressJson: progressJson(), resumable: batchReady});
    } finally {
      for (const remote of remoteFiles) { try { await fetch(`https://generativelanguage.googleapis.com/v1beta/${remote.name}`, {method: "DELETE", headers: {"x-goog-api-key": remote.key}}); } catch { /* Provider also expires uploaded files. */ } }
      if (!continuing && !retained) { try { await ctx.storage.delete(job.storageId); } catch { /* Cleanup is best effort. */ } }
    }
  },
});
