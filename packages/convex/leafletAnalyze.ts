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
    if (!Number.isInteger(modelIndex) || modelIndex < 0 || modelIndex > 3 || !job || (modelIndex === 0 ? job.status !== "queued" : job.status !== "processing")) return;
    const remoteFiles: {name: string; key: string}[] = [];
    const previous = modelIndex > 0 && job.progressJson ? JSON.parse(job.progressJson) : null;
    const trace: string[] = previous?.events ?? [];
    const models: {model: string; status: "waiting" | "running" | "success" | "failed" | "skipped"; startedAt: number | null; finishedAt: number | null; detail: string}[] = previous?.models ?? [...GOOGLE_MODELS, PAID_MODEL].map(model => ({model, status: "waiting", startedAt: null, finishedAt: null, detail: ""}));
    let modelVersion: string | null = null;
    let usedModel: string = LEAFLET_MODEL;
    let stage = "przygotowanie";
    let continuing = false;
    function progressJson() { return JSON.stringify({stage, models, events: trace.slice(-30)}); }
    async function publishProgress() { await ctx.runMutation(internalJobs.update, {id, status: "processing", progressJson: progressJson()}); }
    await publishProgress();
    async function record(response: Response, label: string, started: number) {
      const diagnostic = await inspectGeminiResponse(response, label, Date.now() - started);
      trace.push(diagnostic.line);
      if (diagnostic.modelVersion) modelVersion = diagnostic.modelVersion;
      await publishProgress();
      return diagnostic.line;
    }
    const key = process.env.GEMINI_API_KEY;
    try {
      const pdf = await ctx.storage.get(job.storageId);
      if (!pdf || pdf.size < 5 || pdf.size > MAX_BYTES) throw new PublicError("Plik PDF jest niedostępny lub przekracza 45 MiB.");
      const pdfSize = pdf.size;
      const signature = new TextDecoder().decode(await pdf.slice(0, 5).arrayBuffer());
      if (signature !== "%PDF-") throw new PublicError("Przesłany plik nie jest plikiem PDF.");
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
      let file: GoogleFile;
      try { file = await uploadGooglePdf(generationKey, label); }
      catch { throw new PublicError("Nie udało się przygotować PDF w projekcie " + label + "."); }
      const calendar = leafletCalendar(new Date());
      const upcomingDays = calendar.map(day => `${day.weekday}: ${day.date}`).join(", ");
      const catalogById = new Map(productsCatalog.map(product => [product._id, product.name]));
      if (!catalogById.size || catalogById.size !== productsCatalog.length || productsCatalog.some(product => typeof product._id !== "string" || !product._id || typeof product.name !== "string" || !product.name)) {
        throw new PublicError("Plik katalogu produktów jest nieprawidłowy.");
      }
      const catalogNames = indexCatalogNames(productsCatalog);
      const unambiguousNames = [...catalogNames.values()].flatMap(id => id ? [catalogById.get(id)!] : []);
      const catalogPrompt = `Przeanalizuj gazetkę sklepu ${job.store}. Dziś w Polsce: ${calendar[0].date} (${calendar[0].weekday}); najbliższe dni: ${upcomingDays}.
Przejrzyj kolejno wszystkie strony pliku, również gęsto wypełnione ofertami. Zwróć wszystkie pasujące oferty, nie wybór przykładów. pageCount to łączna liczba stron PDF.
Wybieraj spożywcze składniki posiłków. Pomiń alkohol; gotowe dania (pizza, lasagne, zupki chińskie), pączki, gotowe ciasta (makowiec, sernik, babka, piernik, zawijaniec z orzechami), słodycze, batony, wafelki, chipsy i chrupki; chleb i bułki; jogurty i serki Danio; kawę, herbatę, colę, Sprite i Fantę; kosmetyki, środki higieny i czyszczące. Zwykłe składniki, np. mleko, masło, śmietana, sery do gotowania, mąka i konserwy, są dozwolone.
Uwzględnij ofertę z ceną regularną albo z jednoznacznym rabatem procentowym dla podanej ceny produktu. Pomiń „Super cena” bez ceny regularnej. Cena z ostatnich 30 dni, inna promocja ani cena jednostkowa nie są ceną regularną, chyba że wyraźnie oznaczono ją jako regularną cenę tego produktu. Nie zgaduj cen ani nie przypisuj cen innych produktów. Duplikaty tej samej nazwy i ceny promocyjnej zwróć raz.
leafletStartsAt i leafletEndsAt to zakres całej gazetki z pierwszej strony. Dla oferty h=true oznacza własny termin na stronie lub przy ofercie; h=false tylko gdy jednoznacznie go nie ma. W s i e wpisz tylko własne daty oferty, nie daty całej gazetki.
Daty podawaj YYYY-MM-DD; bez pewności zwróć null. Użyj podanego roku, a gdy go brak, ustal go z kontekstu, uwzględniając, że gazetka mogła zacząć się przed dzisiaj. Dzień tygodnia bez daty oznacza najbliższe nadchodzące wystąpienie według kalendarza powyżej. Koniec nie może poprzedzać początku; nie wymyślaj daty końca.
Pola każdej oferty: p=numer strony od 1; n=nazwa z gazetki; m=dokładna nazwa z katalogu lub null bez jednoznacznego dopasowania; d=cena promocyjna PLN; r=cena regularna PLN z gazetki lub null; pct=procent rabatu liczony od ceny regularnej do podanej ceny d lub null; db=jednostka ceny d; rb=jednostka ceny r; c=warunki promocji i informacja o procencie rabatu; u=gramatura; s=data początku własnego terminu; e=data końca; h=czy oferta ma własny termin. Nieznane wartości to null, z wyjątkiem h. Nie wyliczaj ceny r. pct podaj tylko, gdy procent jednoznacznie dotyczy ceny d za tę samą ilość produktu, np. „57% taniej”; dla rabatu „do”, na drugi produkt, z różnych progów lub innej niepewnej podstawy podaj null. Zapisz w c wymogi karty, aplikacji i liczby sztuk.
Ceny podaj jako liczby dokładnie z gazetki, bez przeliczania. db i rb oceniaj osobno: „100g” tylko dla ceny za 100 g, „kg” za 1 kg, „other” dla innej wyraźnej jednostki, null gdy brak pewności. Cena całego opakowania 100 g nie jest automatycznie ceną za 100 g.
Katalog nazw: ` + JSON.stringify(unambiguousNames);
      const nullableString = {type: ["string", "null"]};
      const nullableNumber = {type: ["number", "null"]};
      const priceBasis = {type: ["string", "null"], enum: ["100g", "kg", "other", null]};
      const responseJsonSchema = {type: "object", properties: {pageCount: {type: "integer"}, leafletStartsAt: nullableString, leafletEndsAt: nullableString, offers: {type: "array", items: {type: "object", properties: {p: {type: "integer"}, n: {type: "string"}, m: nullableString, d: nullableNumber, r: nullableNumber, pct: nullableNumber, db: priceBasis, rb: priceBasis, c: nullableString, u: nullableString, s: nullableString, e: nullableString, h: {type: "boolean"}}, required: ["p", "n", "m", "d", "r", "pct", "db", "rb", "c", "u", "s", "e", "h"]}}}, required: ["pageCount", "leafletStartsAt", "leafletEndsAt", "offers"]};
      let parsed: any = null;
      async function generateGoogle(model: string, generationKey: string, uploaded: GoogleFile, label: string, timeoutMs: number): Promise<any | null> {
        usedModel = model;
        stage = "oczekiwanie na odpowiedź " + model;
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
          const nullablePrice = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
          const validBasis = (value: unknown) => value === null || value === "100g" || value === "kg" || value === "other";
          if (!nullableText(result.leafletStartsAt) || !nullableText(result.leafletEndsAt)) throw new Error("invalid leaflet dates");
          result.offers = result.offers.map((offer: any) => {
            if (!offer || !Number.isInteger(offer.p) || offer.p < 1 || offer.p > result.pageCount ||
                typeof offer.n !== "string" || !offer.n.trim() || !nullableText(offer.m) ||
                !nullablePrice(offer.d) || !nullablePrice(offer.r) || !nullablePrice(offer.pct) || !validBasis(offer.db) || !validBasis(offer.rb) ||
                !nullableText(offer.c) || !nullableText(offer.u) || !nullableText(offer.s) || !nullableText(offer.e) ||
                typeof offer.h !== "boolean") throw new Error("invalid offer");
            return {page: offer.p, productName: offer.n, matchedProductName: offer.m, dealPrice: offer.d,
              regularPrice: offer.r, discountPercent: offer.pct, dealPriceBasis: offer.db, regularPriceBasis: offer.rb,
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
      parsed = await generateGoogle(modelIndex === 3 ? PAID_MODEL : GOOGLE_MODELS[modelIndex], generationKey, file, label, MODEL_TIMEOUT_MS);
      if (!parsed) {
        if (modelIndex === 3) throw new PublicError("Płatny model Gemini nie zakończył analizy. Sprawdź szczegóły w logach.");
        stage = "przygotowanie następnego modelu";
        await publishProgress();
        await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: modelIndex + 1});
        continuing = true;
        return;
      }
      if (!Array.isArray(parsed.offers) || !Number.isInteger(parsed.pageCount) || parsed.pageCount < 1) throw new PublicError("AI zwróciło nieprawidłowy wynik.");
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
      trace.push(`Wynik AI: ${parsed.offers.length} ofert przed filtrowaniem; liczba stron według AI: ${parsed.pageCount}; strony z ofertami: ${pagesWithOffers.size}. Brak ofert na stronie nie dowodzi jej pominięcia.`);
      const pageNumbers = [...pagesWithOffers].sort((a, b) => a - b);
      if (pageNumbers.length) trace.push(`Numery stron z ofertami według AI: ${pageNumbers.slice(0, 60).join(", ")}${pageNumbers.length > 60 ? " (lista skrócona)" : ""}.`);
      trace.push(`Po filtrowaniu: ${activeOffers.length} ofert; ignorowane ręcznie: ${ignoredCount}; wykluczone produkty: ${filterStats.excluded}; brak ceny regularnej lub możliwości jej oszacowania: ${filterStats.missingRegularPrice}; duplikaty: ${filterStats.duplicates}.`);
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
      await ctx.runMutation(internalJobs.update, {id, status: "complete", resultJson, progressJson: progressJson()});
    } catch (error) {
      const message = error instanceof PublicError ? error.message : "Błąd analizy lub komunikacji z usługą AI.";
      const details = ["Model: " + usedModel, "Etap: " + stage, ...trace];
      for (const entry of models) {
        if (entry.status === "waiting") entry.status = "skipped";
        if (entry.status === "running") { entry.status = "failed"; entry.finishedAt = Date.now(); entry.detail = message; }
      }
      stage = "analiza zakończona błędem";
      await ctx.runMutation(internalJobs.update, {id, status: "failed", error: message + "\n\nDiagnostyka:\n" + details.join("\n"), progressJson: progressJson()});
    } finally {
      for (const remote of remoteFiles) { try { await fetch(`https://generativelanguage.googleapis.com/v1beta/${remote.name}`, {method: "DELETE", headers: {"x-goog-api-key": remote.key}}); } catch { /* Provider also expires uploaded files. */ } }
      if (!continuing) { try { await ctx.storage.delete(job.storageId); } catch { /* Cleanup is best effort. */ } }
    }
  },
});
