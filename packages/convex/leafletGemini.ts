import {internalAction, internalMutation, internalQuery, mutation, query} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {stores} from "../shared/data/stableData";
import {requireAdmin} from "./lib/requireAdmin";
import {leafletCalendar} from "./lib/leafletDates";
import {inspectGeminiResponse} from "./lib/leafletGeminiDiagnostics";
import {retryGemini503} from "./lib/leafletRetry";
import {filterIgnoredLeafletOffers, normalizeLeafletProductName, resolveLeafletProduct, resolveRememberedProduct} from "./lib/leafletProductMatch";
import {filterLeafletOffers} from "./lib/leafletOfferFilter";
import productsCatalog from "./products-catalog.json";

const internalJobs = (internal as any).leafletGemini;
const MAX_BYTES = 25 * 1024 * 1024;
const LEAFLET_MODEL = "gemini-flash-lite-latest";
const MAX_OUTPUT_TOKENS = 65536;
class PublicError extends Error {}

export const createUploadUrl = mutation({
  args: {adminSecret: v.string()},
  handler: async (ctx, {adminSecret}) => {
    requireAdmin(adminSecret);
    return ctx.storage.generateUploadUrl();
  },
});

export const start = mutation({
  args: {adminSecret: v.string(), storageId: v.id("_storage"), fileName: v.string(), store: v.union(...stores.map(s => v.literal(s)))},
  handler: async (ctx, args) => {
    requireAdmin(args.adminSecret);
    if (args.fileName.length > 200 || !args.fileName.toLowerCase().endsWith(".pdf")) throw new Error("Wybierz plik PDF.");
    const id = await ctx.db.insert("leafletAnalysisJobs", {storageId: args.storageId, fileName: args.fileName, store: args.store, status: "queued", createdAt: Date.now()});
    await ctx.scheduler.runAfter(0, internalJobs.analyze, {id});
    return id;
  },
});

export const get = query({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => { requireAdmin(adminSecret); return ctx.db.get(id); },
});

export const update = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), status: v.union(v.literal("processing"), v.literal("complete"), v.literal("failed")), resultJson: v.optional(v.string()), error: v.optional(v.string())},
  handler: async (ctx, {id, ...patch}) => { if (await ctx.db.get(id)) await ctx.db.patch(id, patch); },
});

export const getCurrentProducts = internalQuery({
  args: {ids: v.array(v.string())},
  handler: async (ctx, {ids}) => {
    const results = await Promise.all(ids.map(async rawId => {
      const id = ctx.db.normalizeId("products", rawId);
      if (!id) return null;
      const product = await ctx.db.get(id);
      return product ? {id: product._id as string, name: product.name} : null;
    }));
    return results.filter((product): product is {id: string; name: string} => product !== null);
  },
});

export const getInternal = internalQuery({
  args: {id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {id}) => ctx.db.get(id),
});

export const analyze = internalAction({
  args: {id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {id}) => {
    // The job is fetched through an internal query; credentials are never sent to the browser.
    const job = await ctx.runQuery(internalJobs.getInternal, {id});
    if (!job || job.status !== "queued") return;
    await ctx.runMutation(internalJobs.update, {id, status: "processing"});
    let remoteName: string | undefined;
    const trace: string[] = [];
    let modelVersion: string | null = null;
    let stage = "przygotowanie";
    async function record(response: Response, label: string, started: number) {
      const diagnostic = await inspectGeminiResponse(response, label, Date.now() - started);
      trace.push(diagnostic.line);
      if (diagnostic.modelVersion) modelVersion = diagnostic.modelVersion;
    }
    const key = process.env.GEMINI_API_KEY;
    try {
      if (!key) throw new PublicError("Brak konfiguracji GEMINI_API_KEY w Convex.");
      const pdf = await ctx.storage.get(job.storageId);
      if (!pdf || pdf.size < 5 || pdf.size > MAX_BYTES) throw new PublicError("Plik PDF jest niedostępny lub przekracza 25 MB.");
      const signature = new TextDecoder().decode(await pdf.slice(0, 5).arrayBuffer());
      if (signature !== "%PDF-") throw new PublicError("Przesłany plik nie jest plikiem PDF.");
      const base = "https://generativelanguage.googleapis.com";
      const headers = {"x-goog-api-key": key};
      stage = "rozpoczęcie przesyłania PDF";
      let started = Date.now();
      const init = await fetch(`${base}/upload/v1beta/files`, {method: "POST", headers: {...headers, "Content-Type": "application/json", "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(pdf.size), "X-Goog-Upload-Header-Content-Type": "application/pdf"}, body: JSON.stringify({file: {display_name: "Gazetka GotujTo"}})});
      await record(init, "Rozpoczęcie przesyłania PDF", started);
      const url = init.headers.get("x-goog-upload-url");
      if (!init.ok || !url) throw new PublicError(`Nie udało się rozpocząć przesyłania do Gemini (HTTP ${init.status}).`);
      const target = new URL(url);
      if (target.protocol !== "https:" || !(target.hostname === "googleapis.com" || target.hostname.endsWith(".googleapis.com"))) throw new PublicError("Nieprawidłowy adres przesyłania Gemini.");
      stage = "przesyłanie PDF";
      started = Date.now();
      const upload = await fetch(url, {method: "POST", headers: {"Content-Type": "application/pdf", "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"}, body: pdf});
      await record(upload, "Przesłanie PDF", started);
      if (!upload.ok) throw new PublicError(`Nie udało się przesłać PDF do Gemini (HTTP ${upload.status}).`);
      let file = (await upload.json()).file as {name?: string; uri?: string; state?: string};
      if (!file?.name || !/^files\/[a-zA-Z0-9_-]+$/.test(file.name) || !file.uri) throw new PublicError("Nieprawidłowa odpowiedź przesyłania Gemini.");
      remoteName = file.name;
      for (let attempt = 0; file.state === "PROCESSING" && attempt < 15; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        stage = "sprawdzanie gotowości PDF";
        started = Date.now();
        const check = await fetch(`${base}/v1beta/${remoteName}`, {headers});
        await record(check, "Sprawdzenie PDF", started);
        if (!check.ok) throw new PublicError(`Nie udało się sprawdzić pliku Gemini (HTTP ${check.status}).`);
        file = await check.json();
      }
      if (file.state && file.state !== "ACTIVE") throw new PublicError("Gemini nie zakończyło przygotowania pliku. Spróbuj ponownie później.");
      if (!file.uri) throw new PublicError("Gemini nie zwróciło adresu pliku.");
      trace.push("Stan pliku: " + (file.state === "ACTIVE" ? "ACTIVE" : "Google nie podało stanu"));
      const calendar = leafletCalendar(new Date());
      const upcomingDays = calendar.map(day => `${day.weekday}: ${day.date}`).join(", ");
      const prompt = `Przeanalizuj gazetkę ${job.store}. Dzisiaj w Polsce jest ${calendar[0].date} (${calendar[0].weekday}). Najbliższe dni tygodnia, łącznie z dzisiejszym: ${upcomingDays}. Zwróć JSON: {"pageCount": liczba, "offers": [{"page": numer strony od 1, "productName": nazwa produktu spożywczego z gazetki, "dealPrice": liczba PLN lub null, "regularPrice": liczba PLN lub null, "promotionDescription": warunki lub null, "unit": gramatura lub null, "startsAt": data YYYY-MM-DD lub null, "endsAt": data YYYY-MM-DD lub null}]}. Jeśli rok jest podany w gazetce, użyj go. Gdy jest dzień tygodnia bez konkretnej daty lub roku, przyjmij najbliższe nadchodzące wystąpienie tego dnia zgodnie z powyższym kalendarzem. Jeżeli podano dzień i miesiąc bez roku, użyj najbliższej pasującej daty nie wcześniej niż dziś, uwzględniając zmianę roku; jeśli jest też dzień tygodnia, data musi do niego pasować. Dla zakresów dat koniec nie może poprzedzać początku; nie wymyślaj daty końca, jeśli jej nie podano. Jeśli nie potrafisz jednoznacznie wyznaczyć daty, zwróć null. Daty wywnioskowane wymagają sprawdzenia przez administratora. Nie zgaduj cen, nie przypisuj cen innych produktów, pomiń produkty niespożywcze. Ceny z przecinkiem zamień na liczby dziesiętne. Nie traktuj ceny za 100g ani 30-dniowej jako regularnej. Jeśli nie ma dokładnych danych wpisz null.`;
      const catalogById = new Map(productsCatalog.map(product => [product._id, product.name]));
      if (!catalogById.size || catalogById.size !== productsCatalog.length || productsCatalog.some(product => typeof product._id !== "string" || !product._id || typeof product.name !== "string" || !product.name)) {
        throw new PublicError("Plik katalogu produktów jest nieprawidłowy.");
      }
      const catalogPrompt = prompt + `
Wybieraj wyłącznie produkty spożywcze nadające się jako składniki do przygotowania posiłków. Pomijaj:
- alkohol, w tym piwo, wino i napoje alkoholowe;
- gotowe dania i wyroby do bezpośredniego spożycia, np. gotową pizzę i lasagne, pączki, gotowe ciasta (makowiec, sernik, babkę, piernik, zawijaniec z orzechami), batoniki, wafelki, inne słodycze, chipsy, chrupki i zupki chińskie;
- chleb i bułki; jogurty i serki deserowe Danio; kawę, herbatę oraz napoje typu cola, Sprite i Fanta;
- kosmetyki, produkty higieniczne i środki czyszczące, np. żele pod prysznic, kremy do twarzy i płyny do mycia podłóg;
- każdą ofertę bez wyraźnie podanej ceny regularnej, także oferty typu „Super cena”. Nie traktuj ceny za jednostkę, ceny z ostatnich 30 dni ani innej promocji jako ceny regularnej i nigdy jej nie wymyślaj.
Nie odrzucaj zwykłych składników potraw tylko dlatego, że są przetworzone: np. mleko, masło, śmietana, sery do gotowania, mąka i produkty konserwowe są dozwolone. Odróżniaj surowe składniki od gotowych dań. Duplikaty o tej samej nazwie produktu i tej samej cenie promocyjnej zwróć tylko raz.\n` + "Dopasuj każdy produkt z gazetki do ogólnego produktu z poniższego katalogu. W polu matchedProductId podaj wyłącznie dokładne ID z katalogu; jeżeli nie ma jednoznacznego dopasowania, podaj null. Nie zmieniaj nazwy produktu z gazetki w polu productName. Katalog [ID, nazwa]: " + JSON.stringify(productsCatalog.map(product => [product._id, product.name]));
      const nullableString = {type: ["string", "null"]};
      const nullableNumber = {type: ["number", "null"]};
      const responseJsonSchema = {type: "object", properties: {pageCount: {type: "integer"}, offers: {type: "array", items: {type: "object", properties: {page: {type: "integer"}, productName: {type: "string"}, matchedProductId: nullableString, dealPrice: nullableNumber, regularPrice: nullableNumber, promotionDescription: nullableString, unit: nullableString, startsAt: nullableString, endsAt: nullableString}, required: ["page", "productName", "matchedProductId", "dealPrice", "regularPrice", "promotionDescription", "unit", "startsAt", "endsAt"]}}}, required: ["pageCount", "offers"]};
      const generationRequest = JSON.stringify({contents: [{parts: [{text: catalogPrompt}, {file_data: {mime_type: "application/pdf", file_uri: file.uri}}]}], generationConfig: {responseMimeType: "application/json", responseJsonSchema, temperature: 0, maxOutputTokens: MAX_OUTPUT_TOKENS}});
      async function generate(body: string, label: string) {
        stage = label;
        const requestStarted = Date.now();
        try {
          const trial = await fetch(base + "/v1beta/models/" + LEAFLET_MODEL + ":generateContent", {method: "POST", headers: {...headers, "Content-Type": "application/json"}, body});
          await record(trial, label, requestStarted);
          return trial;
        } catch {
          trace.push(label + ": błąd połączenia; czas " + (Date.now() - requestStarted) + " ms");
          throw new PublicError("Nie udało się połączyć z Gemini podczas generowania.");
        }
      }
      const response = await retryGemini503(
        attempt => generate(generationRequest, "Generowanie " + MAX_OUTPUT_TOKENS + (attempt ? ", ponowienie " + attempt : "")),
        delay => new Promise(resolve => setTimeout(resolve, delay)),
      );
      if (!response.ok) {
        if (response.status === 404) {
          // Compare the exact generation endpoint with and without a file, and check
          // file metadata. Report only status codes, never file URLs or credentials.
          const fileCheck = await fetch(`${base}/v1beta/${remoteName}`, {headers});
          const textCheck = await fetch(`${base}/v1beta/models/${LEAFLET_MODEL}:generateContent`, {
            method: "POST", headers: {...headers, "Content-Type": "application/json"},
            body: JSON.stringify({contents: [{parts: [{text: "Napisz OK."}]}], generationConfig: {maxOutputTokens: 8}}),
          });
          const catalog = await fetch(`${base}/v1beta/models?pageSize=100`, {headers});
          const catalogData = catalog.ok ? await catalog.json() : null;
          const names = Array.isArray(catalogData?.models)
            ? catalogData.models.filter((m: {name?: string; supportedGenerationMethods?: string[]}) =>
                /^models\/gemini-[a-z0-9.-]+$/.test(m.name || "") && m.supportedGenerationMethods?.includes("generateContent"))
                .map((m: {name: string}) => m.name.replace("models/", "")).slice(0, 12)
            : [];
          const modelNames = names.length ? names.join(", ") : `brak w pierwszej stronie katalogu (HTTP ${catalog.status})`;
          throw new PublicError(`Gemini HTTP 404: kontrola pliku HTTP ${fileCheck.status}, próba tekstowa HTTP ${textCheck.status}. Modele dostępne do generateContent: ${modelNames}.`);
        }
        if (response.status === 503) throw new PublicError("Gemini jest chwilowo niedostępne. Wszystkie próby analizy zakończyły się HTTP 503; spróbuj później.");
        if (!response.ok) throw new PublicError(`Analiza Gemini nie powiodła się (HTTP ${response.status}). Sprawdź konfigurację i limity API.`);
      }
      const data = await response.json();
      if (data.candidates?.[0]?.finishReason === "MAX_TOKENS") throw new PublicError("Odpowiedź Gemini osiągnęła limit długości. Podziel gazetkę na mniejsze części i spróbuj ponownie; nie zapisano niepełnego wyniku.");
      if (data.candidates?.[0]?.finishReason !== "STOP") throw new PublicError("Gemini nie zakończyło pełnej odpowiedzi; wynik może być niekompletny.");
      const parsed = JSON.parse(data.candidates[0].content.parts.map((part: {text?: string}) => part.text || "").join(""));
      if (!Array.isArray(parsed.offers) || !Number.isInteger(parsed.pageCount) || parsed.pageCount < 1) throw new PublicError("Gemini zwróciło nieprawidłowy wynik.");
      const allNormalizedNames = [...new Set<string>(parsed.offers
        .map((offer: Record<string, unknown>) => typeof offer.productName === "string" ? normalizeLeafletProductName(offer.productName) : "")
        .filter((name: string) => !!name && name.length <= 300))];
      if (allNormalizedNames.length > 2000) throw new PublicError("Wynik zawiera zbyt wiele różnych produktów.");
      const ignoredNames = new Set<string>(await ctx.runQuery((internal as any).leafletIgnored.getForNames, {names: allNormalizedNames}));
      const {offers: notManuallyIgnored} = filterIgnoredLeafletOffers<Record<string, unknown>>(parsed.offers, ignoredNames);
      const ignoredCount = parsed.offers.length - notManuallyIgnored.length;
      const {offers: activeOffers, counts: filterStats} = filterLeafletOffers(notManuallyIgnored);
      const proposedIds = [...new Set<string>(activeOffers
        .map((offer: Record<string, unknown>) => offer.matchedProductId)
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
        const aiMatch = resolveLeafletProduct(offer.matchedProductId, catalogById, currentById);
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
      const resultJson = JSON.stringify({version: 1, store: job.store, source: {name: job.fileName, pageCount: parsed.pageCount}, offers, errors: [], ignoredCount, filterStats, diagnostics: {requestedModel: LEAFLET_MODEL, modelVersion, trace}});
      if (resultJson.length > 900000) throw new PublicError("Wynik analizy jest zbyt duży.");
      await ctx.runMutation(internalJobs.update, {id, status: "complete", resultJson});
    } catch (error) {
      const message = error instanceof PublicError ? error.message : "Błąd analizy lub komunikacji z Gemini.";
      const details = ["Model: " + LEAFLET_MODEL, "Etap: " + stage, ...trace];
      await ctx.runMutation(internalJobs.update, {id, status: "failed", error: message + "\n\nDiagnostyka:\n" + details.join("\n")});
    } finally {
      if (remoteName && key) { try { await fetch(`https://generativelanguage.googleapis.com/v1beta/${remoteName}`, {method: "DELETE", headers: {"x-goog-api-key": key}}); } catch { /* Provider also expires uploaded files. */ } }
      try { await ctx.storage.delete(job.storageId); } catch { /* Cleanup is best effort. */ }
    }
  },
});
