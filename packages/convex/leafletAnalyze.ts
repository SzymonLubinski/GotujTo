"use node";

import {internalAction} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {leafletCalendar} from "./lib/leafletDates";
import {inspectGeminiResponse} from "./lib/leafletGeminiDiagnostics";
import {filterIgnoredLeafletOffers, normalizeLeafletProductName, resolveLeafletProduct, resolveRememberedProduct} from "./lib/leafletProductMatch";
import {filterLeafletOffers} from "./lib/leafletOfferFilter";
import {normalizeLeafletOffers} from "./lib/leafletNormalization";
import {MAX_LEAFLET_BYTES} from "./lib/leafletLimits";
import productsCatalog from "./products-catalog.json";

const internalJobs = (internal as any).leafletGemini;
const MAX_BYTES = MAX_LEAFLET_BYTES;
const LEAFLET_MODEL = "gemini-flash-lite-latest";
const GOOGLE_MODELS = [LEAFLET_MODEL, "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.8-flash"];
const OPENROUTER_MODEL = "meta/muse-ember-1.1:free";
const OPENROUTER_TIMEOUT_MS = 120000;
const OPENAI_MODEL = "gpt-4.1-mini";
const MAX_OUTPUT_TOKENS = 65536;
class PublicError extends Error {}

// Only known, non-sensitive provider codes and fixed descriptions reach the UI.
async function providerErrorDetail(response: Response, provider: "OpenAI" | "OpenRouter"): Promise<string> {
  try {
    const data = await response.clone().json();
    if (provider === "OpenRouter") {
      const source = data?.error?.metadata?.limit_source;
      const reason = data?.error?.metadata?.reason;
      if (source === "openrouter_credits" && reason === "weight_exceeds_budget") {
        return "OpenRouter: szacowany koszt żądania przekracza dostępny budżet (weight_exceeds_budget)";
      }
      const reasons: Record<string, string> = {
        openrouter_key_limit: "osiągnięty limit klucza API",
        openrouter_credits: "żądanie odrzucone przez kontrolę środków lub budżetu; szczegółowa przyczyna nieznana",
        openrouter_in_flight_budget: "chwilowo zajęty limit równoległych żądań",
        openrouter_free_tier_per_minute: "osiągnięty minutowy limit darmowych modeli",
        openrouter_free_tier_daily: "osiągnięty dzienny limit darmowych modeli",
        upstream_provider_shared_pool: "limit dostawcy modelu",
      };
      if (typeof source === "string" && Object.hasOwn(reasons, source)) return `${provider}: ${reasons[source]} (${source})`;
    }
    const code = data?.error?.code;
    const knownCodes = ["insufficient_quota", "credit_balance_exhausted", "api_key_spend_limit_exceeded", "project_spend_limit_exceeded", "organization_spend_limit_exceeded", "organization_usage_limit_exceeded", "rate_limit_exceeded", "model_not_found", "invalid_api_key"];
    if (typeof code === "string" && knownCodes.includes(code)) return `${provider}: kod ${code}`;
    const message = typeof data?.error?.message === "string" ? data.error.message.toLowerCase() : "";
    if (/insufficient credits|not enough credits/.test(message)) return `${provider}: niewystarczające środki lub limit kredytów`;
    if (/maximum.*tokens|more credits|can only afford/.test(message)) return `${provider}: limit środków lub żądanej liczby tokenów`;
    if (/rate.?limit|too many requests/.test(message)) return `${provider}: limit liczby żądań lub tokenów`;
  } catch { /* Do not expose raw provider errors. */ }
  return `${provider}: dostawca nie podał rozpoznanej przyczyny`;
}

// Request only documented, non-identifying key settings; never persist the response body.
async function openRouterKeyDiagnostics(key: string): Promise<string> {
  try {
    const response = await fetch("https://openrouter.ai/api/v1/key", {
      headers: {"Authorization": "Bearer " + key},
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return `OpenRouter: sprawdzenie ustawień klucza HTTP ${response.status}`;
    const data = (await response.json())?.data;
    if (!data || typeof data !== "object") return "OpenRouter: brak danych ustawień klucza";
    const fields: string[] = [];
    if (typeof data.is_free_tier === "boolean") fields.push(`status free tier: ${data.is_free_tier ? "tak" : "nie"}`);
    for (const [field, label] of [["limit", "limit klucza USD"], ["limit_remaining", "pozostały limit klucza USD"], ["usage", "wykorzystanie klucza USD"]] as const) {
      const value = data[field];
      if (value === null && field !== "usage") fields.push(`${label}: brak limitu`);
      else if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1e9) fields.push(`${label}: ${value}`);
    }
    if (["daily", "weekly", "monthly"].includes(data.limit_reset)) fields.push(`reset limitu: ${data.limit_reset}`);
    if (typeof data.expires_at === "string") {
      const expiry = Date.parse(data.expires_at);
      if (Number.isFinite(expiry)) fields.push(`klucz wygasł: ${expiry <= Date.now() ? "tak" : "nie"}`);
    }
    return `OpenRouter: ustawienia klucza HTTP 200; ${fields.length ? fields.join("; ") : "brak dostępnych parametrów"}`;
  } catch {
    return "OpenRouter: nie udało się sprawdzić ustawień klucza (połączenie lub limit czasu 8 s)";
  }
}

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
    let usedModel: string = LEAFLET_MODEL;
    let stage = "przygotowanie";
    async function record(response: Response, label: string, started: number) {
      const diagnostic = await inspectGeminiResponse(response, label, Date.now() - started);
      trace.push(diagnostic.line);
      if (diagnostic.modelVersion) modelVersion = diagnostic.modelVersion;
    }
    const key = process.env.GEMINI_API_KEY;
    try {
      const pdf = await ctx.storage.get(job.storageId);
      if (!pdf || pdf.size < 5 || pdf.size > MAX_BYTES) throw new PublicError("Plik PDF jest niedostępny lub przekracza 45 MiB.");
      const signature = new TextDecoder().decode(await pdf.slice(0, 5).arrayBuffer());
      if (signature !== "%PDF-") throw new PublicError("Przesłany plik nie jest plikiem PDF.");
      const base = "https://generativelanguage.googleapis.com";
      const headers = {"x-goog-api-key": key ?? ""};
      let file: {name?: string; uri?: string; state?: string} | null = null;
      try {
      if (!key) throw new Error("Google nie jest skonfigurowane");
      stage = "rozpoczęcie przesyłania PDF";
      let started = Date.now();
      const init = await fetch(`${base}/upload/v1beta/files`, {method: "POST", headers: {...headers, "Content-Type": "application/json", "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(pdf.size), "X-Goog-Upload-Header-Content-Type": "application/pdf"}, body: JSON.stringify({file: {display_name: "Gazetka GotujTo"}})});
      await record(init, "Rozpoczęcie przesyłania PDF", started);
      const url = init.headers.get("x-goog-upload-url");
      if (!init.ok) throw new Error(`Google HTTP ${init.status}`);
      if (!url) throw new PublicError("Nieprawidłowa odpowiedź przesyłania Gemini.");
      const target = new URL(url);
      if (target.protocol !== "https:" || !(target.hostname === "googleapis.com" || target.hostname.endsWith(".googleapis.com"))) throw new PublicError("Nieprawidłowy adres przesyłania Gemini.");
      stage = "przesyłanie PDF";
      started = Date.now();
      const upload = await fetch(url, {method: "POST", headers: {"Content-Type": "application/pdf", "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"}, body: pdf});
      await record(upload, "Przesłanie PDF", started);
      if (!upload.ok) throw new Error(`Google HTTP ${upload.status}`);
      file = (await upload.json()).file as {name?: string; uri?: string; state?: string};
      if (!file?.name || !/^files\/[a-zA-Z0-9_-]+$/.test(file.name) || !file.uri) throw new PublicError("Nieprawidłowa odpowiedź przesyłania Gemini.");
      remoteName = file.name;
      for (let attempt = 0; file.state === "PROCESSING" && attempt < 15; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        stage = "sprawdzanie gotowości PDF";
        started = Date.now();
        const check = await fetch(`${base}/v1beta/${remoteName}`, {headers});
        await record(check, "Sprawdzenie PDF", started);
        if (!check.ok) throw new Error(`Google HTTP ${check.status}`);
        file = await check.json();
        if (!file) throw new Error("Google nie zwróciło danych pliku");
      }
      if (file.state && file.state !== "ACTIVE") throw new Error("Google nie przygotowało pliku");
      if (!file.uri) throw new PublicError("Gemini nie zwróciło adresu pliku.");
      trace.push("Stan pliku: " + (file.state === "ACTIVE" ? "ACTIVE" : "Google nie podało stanu"));
      } catch (error) {
        if (error instanceof PublicError) throw error;
        trace.push("Przesyłanie do Google niedostępne; przejście do OpenAI.");
        file = null;
      }
      const calendar = leafletCalendar(new Date());
      const upcomingDays = calendar.map(day => `${day.weekday}: ${day.date}`).join(", ");
      const prompt = `Przeanalizuj gazetkę ${job.store}. Dzisiaj w Polsce jest ${calendar[0].date} (${calendar[0].weekday}). Najbliższe dni tygodnia, łącznie z dzisiejszym: ${upcomingDays}. Zwróć JSON: {"pageCount": liczba, "offers": [{"page": numer strony od 1, "productName": nazwa produktu spożywczego z gazetki, "dealPrice": liczba PLN lub null, "regularPrice": liczba PLN lub null, "promotionDescription": warunki lub null, "unit": gramatura lub null, "startsAt": data YYYY-MM-DD lub null, "endsAt": data YYYY-MM-DD lub null}]}. Jeśli rok jest podany w gazetce, użyj go. Gdy jest dzień tygodnia bez konkretnej daty lub roku, przyjmij najbliższe nadchodzące wystąpienie tego dnia zgodnie z powyższym kalendarzem. Jeżeli podano dzień i miesiąc bez roku, użyj najbliższej pasującej daty nie wcześniej niż dziś, uwzględniając zmianę roku; jeśli jest też dzień tygodnia, data musi do niego pasować. Dla zakresów dat koniec nie może poprzedzać początku; nie wymyślaj daty końca, jeśli jej nie podano. Jeśli nie potrafisz jednoznacznie wyznaczyć daty, zwróć null. Daty wywnioskowane wymagają sprawdzenia przez administratora. Nie zgaduj cen, nie przypisuj cen innych produktów, pomiń produkty niespożywcze. Ceny z przecinkiem zamień na liczby dziesiętne. Nie traktuj ceny za 100g ani 30-dniowej jako regularnej. Jeśli nie ma dokładnych danych wpisz null.`;
      const catalogById = new Map(productsCatalog.map(product => [product._id, product.name]));
      if (!catalogById.size || catalogById.size !== productsCatalog.length || productsCatalog.some(product => typeof product._id !== "string" || !product._id || typeof product.name !== "string" || !product.name)) {
        throw new PublicError("Plik katalogu produktów jest nieprawidłowy.");
      }
      const catalogPrompt = prompt.replace("Nie traktuj ceny za 100g ani 30-dniowej jako regularnej.", "Nie traktuj ceny z ostatnich 30 dni jako regularnej.").replace("Jeżeli podano dzień i miesiąc bez roku, użyj najbliższej pasującej daty nie wcześniej niż dziś, uwzględniając zmianę roku; jeśli jest też dzień tygodnia, data musi do niego pasować.", "Jeżeli rok nie jest podany, wyznacz go z kontekstu dat gazetki; uwzględnij, że gazetka mogła rozpocząć się przed dzisiejszym dniem. W razie wątpliwości zwróć null.") + `
Najpierw odczytaj zakres ważności całej gazetki podany na pierwszej stronie i zwróć go w polach leafletStartsAt i leafletEndsAt (YYYY-MM-DD lub null). Jeśli nie widać jednoznacznego zakresu, zwróć null. Dla każdej oferty ustaw hasOwnDate na true, jeśli produkt ma własny termin na swojej stronie lub przy ofercie, a na false tylko jeśli jednoznacznie nie ma takiego terminu. W polach startsAt i endsAt podaj wyłącznie daty osobnego terminu produktu; jeśli go nie ma, zwróć null. Nie przenoś samodzielnie dat całej gazetki do pól produktu.
Podaj ceny dokładnie tak, jak zostały wydrukowane, bez przeliczania. Osobno dla ceny promocyjnej i regularnej podaj dealPriceBasis i regularPriceBasis: "100g" wyłącznie gdy dana cena jest wyraźnie za 100 g, "kg" gdy za 1 kg, "other" dla innej wyraźnej jednostki, null gdy jej nie ustalono. Nie traktuj ceny jednostkowej za 100 g jako ceny regularnej, chyba że jest wyraźnie oznaczona jako regularna cena tego produktu. Nie przypisuj ceny za 100 g dla opakowania 100 g, jeśli cena dotyczy całego opakowania. Cena regularna i promocyjna mogą mieć różne jednostki; oceniaj je osobno.
Wybieraj wyłącznie produkty spożywcze nadające się jako składniki do przygotowania posiłków. Pomijaj:
- alkohol, w tym piwo, wino i napoje alkoholowe;
- gotowe dania i wyroby do bezpośredniego spożycia, np. gotową pizzę i lasagne, pączki, gotowe ciasta (makowiec, sernik, babkę, piernik, zawijaniec z orzechami), batoniki, wafelki, inne słodycze, chipsy, chrupki i zupki chińskie;
- chleb i bułki; jogurty i serki deserowe Danio; kawę, herbatę oraz napoje typu cola, Sprite i Fanta;
- kosmetyki, produkty higieniczne i środki czyszczące, np. żele pod prysznic, kremy do twarzy i płyny do mycia podłóg;
- każdą ofertę bez wyraźnie podanej ceny regularnej, także oferty typu „Super cena”. Nie traktuj ceny jednostkowej jako regularnej, jeśli nie jest wyraźnie oznaczona jako regularna; ceny z ostatnich 30 dni ani innej promocji nie traktuj jako ceny regularnej i nigdy jej nie wymyślaj.
Nie odrzucaj zwykłych składników potraw tylko dlatego, że są przetworzone: np. mleko, masło, śmietana, sery do gotowania, mąka i produkty konserwowe są dozwolone. Odróżniaj surowe składniki od gotowych dań. Duplikaty o tej samej nazwie produktu i tej samej cenie promocyjnej zwróć tylko raz.\n` + "Dopasuj każdy produkt z gazetki do ogólnego produktu z poniższego katalogu. W polu matchedProductId podaj wyłącznie dokładne ID z katalogu; jeżeli nie ma jednoznacznego dopasowania, podaj null. Nie zmieniaj nazwy produktu z gazetki w polu productName. Katalog [ID, nazwa]: " + JSON.stringify(productsCatalog.map(product => [product._id, product.name]));
      const nullableString = {type: ["string", "null"]};
      const nullableNumber = {type: ["number", "null"]};
      const priceBasis = {type: ["string", "null"], enum: ["100g", "kg", "other", null]};
      const responseJsonSchema = {type: "object", properties: {pageCount: {type: "integer"}, leafletStartsAt: nullableString, leafletEndsAt: nullableString, offers: {type: "array", items: {type: "object", properties: {page: {type: "integer"}, productName: {type: "string"}, matchedProductId: nullableString, dealPrice: nullableNumber, regularPrice: nullableNumber, dealPriceBasis: priceBasis, regularPriceBasis: priceBasis, promotionDescription: nullableString, unit: nullableString, startsAt: nullableString, endsAt: nullableString, hasOwnDate: {type: "boolean"}}, required: ["page", "productName", "matchedProductId", "dealPrice", "regularPrice", "dealPriceBasis", "regularPriceBasis", "promotionDescription", "unit", "startsAt", "endsAt", "hasOwnDate"]}}}, required: ["pageCount", "leafletStartsAt", "leafletEndsAt", "offers"]};
      const strictSchema = {...responseJsonSchema, additionalProperties: false, properties: {...responseJsonSchema.properties, offers: {...responseJsonSchema.properties.offers, items: {...responseJsonSchema.properties.offers.items, additionalProperties: false}}}};
      let parsed: any = null;
      if (file?.uri) {
        const generationRequest = JSON.stringify({contents: [{parts: [{text: catalogPrompt}, {file_data: {mime_type: "application/pdf", file_uri: file.uri}}]}], generationConfig: {responseMimeType: "application/json", responseJsonSchema, temperature: 0, maxOutputTokens: MAX_OUTPUT_TOKENS}});
        for (const model of GOOGLE_MODELS) {
          usedModel = model;
          stage = "analiza Google";
          const started = Date.now();
          const timeoutMs = model === LEAFLET_MODEL ? 90000 : 60000;
          let response: Response;
          try {
            response = await fetch(base + "/v1beta/models/" + model + ":generateContent", {method: "POST", headers: {...headers, "Content-Type": "application/json"}, body: generationRequest, signal: AbortSignal.timeout(timeoutMs)});
          } catch (error) {
            const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
            trace.push("Google " + model + (timeout ? ": przekroczono limit czasu " + timeoutMs / 1000 + " s" : ": błąd połączenia"));
            continue;
          }
          await record(response, "Generowanie " + model, started);
          if (!response.ok) {
            if (response.status === 404 || response.status === 429 || response.status >= 500) continue;
            throw new PublicError(`Analiza Google nie powiodła się (HTTP ${response.status}). Sprawdź konfigurację API.`);
          }
          const data = await response.json();
          if (data.candidates?.[0]?.finishReason === "MAX_TOKENS") throw new PublicError("Odpowiedź osiągnęła limit długości. Podziel gazetkę na mniejsze części; nie zapisano niepełnego wyniku.");
          if (data.candidates?.[0]?.finishReason !== "STOP") throw new PublicError("Google nie zakończyło pełnej odpowiedzi; wynik może być niekompletny.");
          parsed = JSON.parse(data.candidates[0].content.parts.map((part: {text?: string}) => part.text || "").join(""));
          break;
        }
      }
      if (!parsed) {
        const openRouterKey = process.env.OPENROUTER_API_KEY;
        if (openRouterKey) {
          stage = "analiza OpenRouter";
          usedModel = OPENROUTER_MODEL;
          let failureReason = "błąd połączenia lub przekroczenie czasu oczekiwania";
          try {
            const pdfUrl = await ctx.storage.getUrl(job.storageId);
            if (!pdfUrl) { failureReason = "nie udało się udostępnić PDF"; throw new Error(); }
            trace.push(`OpenRouter: PDF ${(pdf.size / (1024 * 1024)).toFixed(2)} MiB; format PDF: native; schemat odpowiedzi: JSON; limit odpowiedzi: 32768 tokenów; limit czasu: ${OPENROUTER_TIMEOUT_MS / 1000} s`);
            const started = Date.now();
            let response: Response;
            try {
              response = await fetch("https://openrouter.ai/api/v1/responses", {
                method: "POST",
                headers: {"Authorization": "Bearer " + openRouterKey, "Content-Type": "application/json"},
                signal: AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
                body: JSON.stringify({
                  model: OPENROUTER_MODEL,
                  max_output_tokens: 32768,
                  input: [{role: "user", content: [{type: "input_text", text: catalogPrompt}, {type: "input_file", filename: "gazetka.pdf", file_url: pdfUrl}]}],
                  text: {format: {type: "json_schema", name: "leaflet_offers", strict: true, schema: strictSchema}},
                  plugins: [{id: "file-parser", pdf: {engine: "native"}}],
                }),
              });
            } catch (error) {
              const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
              failureReason = timeout ? `przekroczono limit czasu ${OPENROUTER_TIMEOUT_MS / 1000} s` : "błąd połączenia";
              trace.push(`OpenRouter: ${failureReason}; czas ${Date.now() - started} ms`);
              throw error;
            }
            trace.push("OpenRouter " + OPENROUTER_MODEL + ": HTTP " + response.status + "; czas " + (Date.now() - started) + " ms");
            failureReason = "żądanie zostało odrzucone przez OpenRouter";
            if (!response.ok) {
              trace.push(await providerErrorDetail(response, "OpenRouter"));
              const retryAfter = response.headers.get("retry-after");
              if (retryAfter && /^\d{1,6}$/.test(retryAfter)) trace.push(`OpenRouter: zalecany czas do ponowienia ${retryAfter} s`);
              trace.push(await openRouterKeyDiagnostics(openRouterKey));
              throw new Error();
            }
            const data = await response.json();
            failureReason = "niepełna lub nieprawidłowa odpowiedź";
            if (data.status !== "completed") {
              const status = ["queued", "in_progress", "incomplete", "failed", "cancelled"].includes(data.status) ? data.status : "nieznany";
              trace.push(`OpenRouter: status odpowiedzi ${status}`);
              throw new Error();
            }
            const parts = Array.isArray(data.output) ? data.output.flatMap((item: any) => Array.isArray(item.content) ? item.content : []) : [];
            const outputText = parts.filter((part: any) => part.type === "output_text" && typeof part.text === "string").map((part: any) => part.text).join("");
            const candidate = JSON.parse(outputText);
            if (!Number.isInteger(candidate?.pageCount) || candidate.pageCount < 1 || !Array.isArray(candidate.offers)) throw new Error();
            if (candidate.offers.length === 0) { failureReason = "model nie zwrócił żadnych ofert"; throw new Error(); }
            parsed = candidate;
            modelVersion = typeof data.model === "string" && /^[a-zA-Z0-9._:/-]{1,120}$/.test(data.model) ? data.model : OPENROUTER_MODEL;
          } catch {
            trace.push("OpenRouter: " + failureReason + "; próba OpenAI.");
          }
        } else {
          trace.push("OpenRouter nie jest skonfigurowany; próba OpenAI.");
        }
      }
      if (!parsed) {
        stage = "analiza OpenAI";
        usedModel = OPENAI_MODEL;
        const openAiKey = process.env.OPENAI_API_KEY;
        if (!openAiKey) throw new PublicError("Modele Google są niedostępne, a OpenAI nie jest skonfigurowane. Dodaj OPENAI_API_KEY w Convex.");
        const pdfUrl = await ctx.storage.getUrl(job.storageId);
        if (!pdfUrl) throw new PublicError("Nie udało się udostępnić PDF do analizy OpenAI.");
        const started = Date.now();
        let response: Response;
        try {
          response = await fetch("https://api.openai.com/v1/responses", {
            method: "POST",
            headers: {"Authorization": "Bearer " + openAiKey, "Content-Type": "application/json"},
            signal: AbortSignal.timeout(180000),
            body: JSON.stringify({model: OPENAI_MODEL, store: false, max_output_tokens: 32768, input: [{role: "user", content: [{type: "input_text", text: catalogPrompt}, {type: "input_file", file_url: pdfUrl}]}], text: {format: {type: "json_schema", name: "leaflet_offers", strict: true, schema: strictSchema}}}),
          });
        } catch {
          trace.push("OpenAI: błąd połączenia");
          throw new PublicError("Nie udało się połączyć z OpenAI po nieudanych próbach Google.");
        }
        trace.push("OpenAI " + OPENAI_MODEL + ": HTTP " + response.status + "; czas " + (Date.now() - started) + " ms");
        if (!response.ok) {
          trace.push(await providerErrorDetail(response, "OpenAI"));
          throw new PublicError(`Analiza OpenAI nie powiodła się (HTTP ${response.status}). Sprawdź szczegóły w diagnostyce.`);
        }
        const data = await response.json();
        if (data.status !== "completed") throw new PublicError("OpenAI nie zakończyło pełnej odpowiedzi. Podziel gazetkę na mniejsze części i spróbuj ponownie.");
        const parts = Array.isArray(data.output) ? data.output.flatMap((item: any) => Array.isArray(item.content) ? item.content : []) : [];
        const outputText = parts.filter((part: any) => part.type === "output_text" && typeof part.text === "string").map((part: any) => part.text).join("");
        if (!outputText) throw new PublicError("OpenAI nie zwróciło wyniku analizy.");
        try { parsed = JSON.parse(outputText); }
        catch { throw new PublicError("OpenAI zwróciło nieprawidłowy wynik analizy."); }
        modelVersion = OPENAI_MODEL;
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
      const resultJson = JSON.stringify({version: 1, store: job.store, source: {name: job.fileName, pageCount: parsed.pageCount}, offers, errors: [], ignoredCount, filterStats, diagnostics: {requestedModel: usedModel, modelVersion, trace}});
      if (resultJson.length > 900000) throw new PublicError("Wynik analizy jest zbyt duży.");
      await ctx.runMutation(internalJobs.update, {id, status: "complete", resultJson});
    } catch (error) {
      const message = error instanceof PublicError ? error.message : "Błąd analizy lub komunikacji z usługą AI.";
      const details = ["Model: " + usedModel, "Etap: " + stage, ...trace];
      await ctx.runMutation(internalJobs.update, {id, status: "failed", error: message + "\n\nDiagnostyka:\n" + details.join("\n")});
    } finally {
      if (remoteName && key) { try { await fetch(`https://generativelanguage.googleapis.com/v1beta/${remoteName}`, {method: "DELETE", headers: {"x-goog-api-key": key}}); } catch { /* Provider also expires uploaded files. */ } }
      try { await ctx.storage.delete(job.storageId); } catch { /* Cleanup is best effort. */ }
    }
  },
});
