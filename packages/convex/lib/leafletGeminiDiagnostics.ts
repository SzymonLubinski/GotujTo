// Only fixed labels and explicitly validated provider fields leave the backend.
export async function inspectGeminiResponse(response: Response, label: string, elapsedMs: number) {
  let payload: any = null;
  try { payload = await response.clone().json(); } catch { /* No readable JSON body. */ }
  const parts = [label + ": HTTP " + response.status, "czas " + Math.max(0, Math.round(elapsedMs)) + " ms"];
  const error = payload?.error;
  const statuses = ["UNAVAILABLE", "RESOURCE_EXHAUSTED", "INVALID_ARGUMENT", "NOT_FOUND", "PERMISSION_DENIED", "UNAUTHENTICATED", "INTERNAL", "DEADLINE_EXCEEDED", "FAILED_PRECONDITION"];
  if (statuses.includes(error?.status)) parts.push("status Google " + error.status);
  if (Number.isInteger(error?.code) && error.code >= 100 && error.code <= 599) parts.push("kod Google " + error.code);
  const message = typeof error?.message === "string" ? error.message.toLowerCase() : "";
  if (message) {
    if (/overload|high demand|high traffic|at capacity/.test(message)) parts.push("Google wskazuje przeciążenie lub duży ruch");
    else if (/deadline|timed? out|timeout/.test(message)) parts.push("Google wskazuje przekroczony czas oczekiwania");
    else if (/quota|rate.?limit|resource.?exhaust/.test(message)) parts.push("Google wskazuje limit lub wyczerpanie zasobów");
    else if (/unavailable|temporarily unavailable/.test(message)) parts.push("Google wskazuje niedostępność usługi");
    else if (/invalid argument|invalid request/.test(message)) parts.push("Google wskazuje nieprawidłowe żądanie");
    else parts.push("Google podało opis, którego nie rozpoznano");
  } else if (!response.ok) parts.push("brak opisu błędu od Google");
  const retryHeader = response.headers.get("retry-after");
  if (retryHeader && /^\d{1,6}$/.test(retryHeader)) parts.push("Retry-After " + retryHeader + " s");
  if (Array.isArray(error?.details)) {
    for (const detail of error.details) {
      if (typeof detail?.["@type"] === "string" && detail["@type"].endsWith("/google.rpc.RetryInfo") && typeof detail.retryDelay === "string" && /^\d{1,6}(?:\.\d{1,3})?s$/.test(detail.retryDelay)) {
        parts.push("zalecane ponowienie po " + detail.retryDelay);
        break;
      }
    }
  }
  const finish = payload?.candidates?.[0]?.finishReason;
  const finishes = ["STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT"];
  if (finishes.includes(finish)) parts.push("zakończenie " + finish);
  else if (response.ok && label.startsWith("Generowanie")) parts.push("brak znanego powodu zakończenia");
  const rawVersion = payload?.modelVersion;
  const modelVersion = typeof rawVersion === "string" && /^gemini-[a-z0-9][a-z0-9._-]{0,70}$/i.test(rawVersion) ? rawVersion : null;
  if (modelVersion) parts.push("wersja " + modelVersion);
  const usage = payload?.usageMetadata;
  for (const [key, name] of [["promptTokenCount", "tokeny wejściowe"], ["candidatesTokenCount", "tokeny odpowiedzi"], ["thoughtsTokenCount", "tokeny rozumowania"], ["totalTokenCount", "tokeny razem"]] as const) {
    if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) parts.push(name + " " + usage[key]);
  }
  return {line: parts.join("; "), modelVersion};
}
