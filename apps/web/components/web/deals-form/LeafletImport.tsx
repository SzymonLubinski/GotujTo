"use client"

import {useEffect, useRef, useState} from "react"
import type {Id} from "@gotujto/convex/_generated/dataModel"
import {createLeafletUploadAction, startLeafletAnalysisAction, getLeafletAnalysisAction, cancelLeafletAnalysisAction, resumeLeafletAnalysisAction, discardLeafletAnalysisAction, listIgnoredLeafletProductsAction, ignoreLeafletProductAction, restoreLeafletProductAction, leafletFeedbackSummaryAction} from "@/app/actions"
import {filterIgnoredLeafletOffers, refreshLeafletOfferMatches, remapSelectedLeafletOffers} from "@gotujto/convex/lib/leafletProductMatch"
import {MAX_LEAFLET_BYTES} from "@gotujto/convex/lib/leafletLimits"
import {Check, ChevronDown, EyeOff, FileText, RotateCcw, Sparkles, Upload} from "lucide-react"
import {z} from "zod"
import {stores} from "@gotujto/shared/data/stableData"
import {Button} from "@/components/ui/button"
import LeafletMatchManager, {type LeafletMatch} from "./LeafletMatchManager"
import {getLeafletOfferAttention, hasAvailableLeafletMatch, reconcileLeafletSelection} from "@/lib/leafletOfferAttention"
import {fetchLeafletJob} from "@/lib/leafletJobPolling"

const offerSchema = z.object({
    page: z.number().int().positive(),
    productName: z.string().trim().min(1).max(300),
    originalProductName: z.string().trim().min(1).max(300).optional(),
    matchedProductId: z.string().nullable().optional(),
    matchedProductName: z.string().nullable().optional(),
    matchedGroupId: z.string().nullable().optional(),
    matchedGroupName: z.string().nullable().optional(),
    groupName: z.string().optional(),
    groupRestricted: z.boolean().optional(),
    groupVerified: z.boolean().optional(),
    category: z.enum(["skladnik", "alkohol", "czystosc", "higiena", "napoje_wykluczone", "danie_gotowe", "slodycze_przekaski", "pieczywo", "jogurt_danio", "inne_wykluczone", "niepewne"]).optional(),
    matchUnavailable: z.boolean().optional(),
    matchConflict: z.boolean().optional(),
    matchSource: z.enum(["remembered", "rememberedVariant", "ai", "catalog"]).nullable().optional(),
    aiMatchedProductId: z.string().nullable().optional(),
    aiMatchedProductName: z.string().nullable().optional(),
    aiMatchUnavailable: z.boolean().optional(),
    aiMatchSource: z.enum(["ai", "catalog"]).nullable().optional(),
    aiMatchConflict: z.boolean().optional(),
    promotionDescription: z.string().nullable(),
    startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    endsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    originalStartsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    originalEndsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    unit: z.string().nullable(),
    warnings: z.array(z.string().max(500)).max(20).optional(),
})

const resultSchema = z.object({
    version: z.literal(1),
    store: z.enum(stores),
    source: z.object({name: z.string().max(300), pageCount: z.number().int().positive()}),
    offers: z.array(offerSchema).max(2000),
    errors: z.array(z.object({page: z.number().int().positive(), message: z.string().max(1000)})).max(2000).optional(),
    diagnostics: z.object({requestedModel: z.string(), modelVersion: z.string().nullable(), pagesWithOffers: z.number().int().nonnegative().optional(), trace: z.array(z.string()).max(30)}).optional(),
    ignoredCount: z.number().int().nonnegative().optional(),
    filterStats: z.object({excluded: z.number().int().nonnegative(), duplicates: z.number().int().nonnegative()}).optional(),
})

const progressSchema = z.object({
    stage: z.string(),
    models: z.array(z.object({
        model: z.string(),
        status: z.enum(["waiting", "running", "success", "failed", "skipped"]),
        startedAt: z.number().nullable(),
        finishedAt: z.number().nullable(),
        detail: z.string(),
    })).min(1).max(4),
    events: z.array(z.string()).max(30),
})
type LeafletProgress = z.infer<typeof progressSchema>
const freeModelNames = ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.6-flash"]
const modelStatus = {waiting: "Oczekuje", running: "W trakcie", success: "Zakończono", failed: "Błąd", skipped: "Nie uruchomiono"} as const

export type LeafletOffer = z.infer<typeof offerSchema>
export type LeafletResult = z.infer<typeof resultSchema>

export default function LeafletImport({onImport}: {onImport: (result: LeafletResult, offers: LeafletOffer[]) => void}) {
    const [result, setResult] = useState<LeafletResult | null>(null)
    const [selected, setSelected] = useState<Set<number>>(new Set())
    const manuallyChangedSelection = useRef<Set<number>>(new Set())
    const [expanded, setExpanded] = useState<Record<number, boolean>>({})
    const [error, setError] = useState<string | null>(null)
    const [pdf, setPdf] = useState<File | null>(null)
    const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
    const [previewPage, setPreviewPage] = useState<number | null>(null)
    const [matchSyncError, setMatchSyncError] = useState(false)
    const [matchBusy, setMatchBusy] = useState(false)
    const [pendingMatches, setPendingMatches] = useState<LeafletMatch[] | null>(null)
    const previewRef = useRef<HTMLElement | null>(null)
    const [store, setStore] = useState<string>(stores[0])
    const [jobId, setJobId] = useState<string | null>(null)
    const [jobStatus, setJobStatus] = useState<string | null>(null)
    const [analysisMode, setAnalysisMode] = useState<"free" | "paid">("free")
    const [resumeExpiresAt, setResumeExpiresAt] = useState<number | null>(null)
    const [resumeBusy, setResumeBusy] = useState(false)
    const [cancelBusy, setCancelBusy] = useState(false)
    const [pollVersion, setPollVersion] = useState(0)
    const [progress, setProgress] = useState<LeafletProgress | null>(null)
    const [logsOpen, setLogsOpen] = useState(true)
    const [now, setNow] = useState(() => Date.now())
    const [busy, setBusy] = useState(false)
    const [ignored, setIgnored] = useState<{sourceName: string; normalizedName: string}[]>([])
    const [ignoreBusy, setIgnoreBusy] = useState<string | null>("load")
    const [ignoreMessage, setIgnoreMessage] = useState<string | null>(null)
    const [ignoreError, setIgnoreError] = useState<string | null>(null)
    const [feedbackSummary, setFeedbackSummary] = useState<Awaited<ReturnType<typeof leafletFeedbackSummaryAction>> | null>(null)
    const [feedbackSummaryError, setFeedbackSummaryError] = useState(false)
    const [feedbackSummaryBusy, setFeedbackSummaryBusy] = useState(false)
    const feedbackDetailsRef = useRef<HTMLDetailsElement | null>(null)

    async function loadFeedbackSummary() {
        setFeedbackSummaryBusy(true); setFeedbackSummaryError(false)
        try { setFeedbackSummary(await leafletFeedbackSummaryAction()) }
        catch { setFeedbackSummaryError(true) }
        finally { setFeedbackSummaryBusy(false) }
    }

    useEffect(() => {
        if (!pdf) { setPdfPreviewUrl(null); return }
        const url = URL.createObjectURL(pdf)
        setPdfPreviewUrl(url)
        return () => URL.revokeObjectURL(url)
    }, [pdf])
    useEffect(() => {
        let active = true
        listIgnoredLeafletProductsAction().then(items => {
            if (active) setIgnored(items)
        }).catch(() => {
            if (active) setIgnoreError("Nie udało się pobrać listy ignorowanych produktów.")
        }).finally(() => {
            if (active) setIgnoreBusy(null)
        })
        return () => { active = false }
    }, [])
    useEffect(() => { setJobId(localStorage.getItem("gotujto-leaflet-job")) }, [])
    useEffect(() => {
        if (!jobId) return
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [jobId])
    useEffect(() => {
        if (!jobId) return
        let active = true
        let timer: ReturnType<typeof setTimeout>
        async function poll() {
            const response = await fetchLeafletJob(() => getLeafletAnalysisAction(jobId!))
            if (!active) return
            if (response.kind === "retry") {
                setError("Nie udało się sprawdzić postępu. Analiza może nadal trwać; ponawiam połączenie.")
                timer = setTimeout(poll, 5000)
                return
            }
            function finishWithError(message: string) {
                setError(message)
                localStorage.removeItem("gotujto-leaflet-job")
                setJobId(null)
            }
            if (response.kind === "missing") { finishWithError("Nie znaleziono zadania analizy."); return }
            const job = response.job
            setError(null)
            setJobStatus(job.status)
            setAnalysisMode(job.analysisMode === "paid" ? "paid" : "free")
            setResumeExpiresAt(job.resumeExpiresAt ?? null)
            if (job.progressJson) {
                try {
                    const parsedProgress = progressSchema.safeParse(JSON.parse(job.progressJson))
                    if (parsedProgress.success) setProgress(parsedProgress.data)
                } catch { /* Older jobs can have no compatible progress data. */ }
            }
            if (job.status === "complete") {
                try {
                    const parsed = resultSchema.safeParse(JSON.parse(job.resultJson || ""))
                    if (!parsed.success) throw new Error("invalid result")
                    setResult({...parsed.data, offers: parsed.data.offers.map(offer => ({...offer, originalStartsAt: offer.startsAt, originalEndsAt: offer.endsAt}))})
                    setMatchSyncError(false)
                    setPreviewPage(parsed.data.offers[0]?.page ?? 1)
                    setExpanded({})
                    manuallyChangedSelection.current.clear()
                    setSelected(new Set(parsed.data.offers.flatMap((offer, index) =>
                        hasAvailableLeafletMatch(offer) ? [index] : [],
                    )))
                    localStorage.removeItem("gotujto-leaflet-job")
                    setJobId(null)
                    if (feedbackDetailsRef.current?.open) void loadFeedbackSummary()
                } catch {
                    finishWithError("AI zwróciło dane w nieprawidłowym formacie. Nie zapisano promocji.")
                }
                return
            }
            if (job.status === "failed") {
                if (job.resumeExpiresAt !== undefined) setError(job.error || "Analiza nie powiodła się.")
                else finishWithError(job.error || "Analiza nie powiodła się.")
                return
            }
            if (job.status === "cancelled") {
                localStorage.removeItem("gotujto-leaflet-job")
                setJobId(null)
                return
            }
            timer = setTimeout(poll, 2000)
        }
        void poll()
        return () => { active = false; clearTimeout(timer) }
    }, [jobId, pollVersion])

    async function cancelAnalysis() {
        if (!jobId || cancelBusy) return
        setCancelBusy(true)
        try {
            const response = await cancelLeafletAnalysisAction(jobId)
            if (response.status === "cancelled") {
                setError(null)
                setJobStatus("cancelled")
                localStorage.removeItem("gotujto-leaflet-job")
                setJobId(null)
            } else {
                setPollVersion(previous => previous + 1)
            }
        } catch {
            setError("Nie udało się potwierdzić zatrzymania. Sprawdzam stan analizy; jeśli nadal trwa, spróbuj ponownie.")
            setPollVersion(previous => previous + 1)
        } finally { setCancelBusy(false) }
    }

    async function resumeAnalysis() {
        if (!jobId || resumeBusy) return
        setResumeBusy(true)
        try {
            const response = await resumeLeafletAnalysisAction(jobId)
            if (response.ok === false) {
                setError(response.reason === "expired" ? "Czas na wznowienie minął. Odrzuć postęp i rozpocznij nową analizę." : response.reason === "file_missing" ? "Zapisany PDF nie jest już dostępny. Odrzuć postęp i wybierz gazetkę ponownie." : "Nie znaleziono zapisanej analizy.")
                return
            }
            setError(null)
            setResumeExpiresAt(null)
            setJobStatus("processing")
            setPollVersion(previous => previous + 1)
        } catch {
            // The request may have succeeded even if its response was lost.
            setError("Nie udało się potwierdzić wznowienia. Sprawdzam stan analizy.")
            setPollVersion(previous => previous + 1)
        } finally { setResumeBusy(false) }
    }

    async function discardAnalysis() {
        if (!jobId || resumeBusy) return
        setResumeBusy(true)
        try {
            const response = await discardLeafletAnalysisAction(jobId)
            if (!response.ok) {
                setError("Analiza jest już uruchomiona. Sprawdzam jej stan.")
                setPollVersion(previous => previous + 1)
                return
            }
            localStorage.removeItem("gotujto-leaflet-job")
            setJobId(null); setJobStatus(null); setResumeExpiresAt(null); setError(null); setProgress(null)
        } catch {
            setError("Nie udało się odrzucić zapisanego postępu. Spróbuj ponownie.")
        } finally { setResumeBusy(false) }
    }

    async function startAnalysis(mode: "free" | "paid") {
        if (!pdf || busy || jobId) return
        if (!pdf.name.toLowerCase().endsWith(".pdf") || pdf.size <= 0 || pdf.size > MAX_LEAFLET_BYTES) {
            setError("Wybierz plik PDF o rozmiarze maksymalnie 45 MiB.")
            return
        }
        if (pdf.name.length > 200) {
            setError("Nazwa pliku PDF może mieć maksymalnie 200 znaków.")
            return
        }
        setAnalysisMode(mode); setBusy(true); setError(null); setResult(null); setProgress(null)
        let preparedId: string | null = null
        let uploadCompleted = false
        try {
            const {id, uploadUrl} = await createLeafletUploadAction(pdf.name, pdf.size, store, mode)
            preparedId = id
            localStorage.setItem("gotujto-leaflet-job", id)
            setJobId(id); setJobStatus("uploading")
            const uploaded = await fetch(uploadUrl, {method: "PUT", headers: {"Content-Type": "application/pdf"}, body: pdf})
            if (!uploaded.ok) throw new Error("Nie udało się przesłać pliku.")
            uploadCompleted = true
            if (!await startLeafletAnalysisAction(id)) throw new Error("Nie udało się uruchomić analizy.")
            setJobStatus("queued"); setPollVersion(previous => previous + 1)
        } catch (err) {
            if (preparedId && !uploadCompleted) {
                try {
                    await cancelLeafletAnalysisAction(preparedId)
                    localStorage.removeItem("gotujto-leaflet-job")
                    setJobId(null); setJobStatus(null)
                } catch { setPollVersion(previous => previous + 1) }
            } else if (preparedId) setPollVersion(previous => previous + 1)
            setError(preparedId && !uploadCompleted ? "Nie udało się przesłać PDF do R2. Sprawdź połączenie oraz konfigurację CORS magazynu R2." : err instanceof Error ? err.message : "Nie udało się uruchomić analizy.")
        }
        finally { setBusy(false) }
    }

    async function ignoreOffer(index: number) {
        if (!result || ignoreBusy) return
        const name = result.offers[index]?.productName.trim()
        if (!name) return
        setIgnoreBusy("offer:" + index); setIgnoreError(null); setIgnoreMessage(null)
        try {
            const item = await ignoreLeafletProductAction(name, result.store)
            const filtered = filterIgnoredLeafletOffers(result.offers, new Set([item.normalizedName]))
            const count = result.offers.length - filtered.offers.length
            setIgnored(previous => [...previous.filter(existing => existing.normalizedName !== item.normalizedName), item])
            setResult(previous => previous ? {...previous, offers: filtered.keptIndices.map(i => previous.offers[i]), ignoredCount: (previous.ignoredCount ?? 0) + count} : previous)
            setSelected(previous => remapSelectedLeafletOffers(previous, filtered.keptIndices))
            manuallyChangedSelection.current = remapSelectedLeafletOffers(manuallyChangedSelection.current, filtered.keptIndices)
            setExpanded(previous => {
                const next: Record<number, boolean> = {}
                filtered.keptIndices.forEach((oldIndex, newIndex) => {
                    if (oldIndex in previous) next[newIndex] = previous[oldIndex]
                })
                return next
            })
            setIgnoreMessage("Zapamiętano: „" + item.sourceName + "” będzie pomijany w kolejnych analizach." + (item.feedbackError ? " Nie udało się zapisać tej informacji w rejestrze uwag." : ""))
            if (feedbackDetailsRef.current?.open) void loadFeedbackSummary()
        } catch {
            setIgnoreError("Nie udało się zapamiętać ignorowanego produktu.")
        } finally { setIgnoreBusy(null) }
    }

    async function restoreIgnored(item: {sourceName: string; normalizedName: string}) {
        if (ignoreBusy) return
        setIgnoreBusy("restore:" + item.normalizedName); setIgnoreError(null); setIgnoreMessage(null)
        try {
            await restoreLeafletProductAction(item.normalizedName)
            setIgnored(previous => previous.filter(existing => existing.normalizedName !== item.normalizedName))
            setIgnoreMessage("Przywrócono „" + item.sourceName + "” do kolejnych analiz. Aby zobaczyć go w bieżących wynikach, uruchom analizę ponownie.")
        } catch {
            setIgnoreError("Nie udało się przywrócić produktu.")
        } finally { setIgnoreBusy(null) }
    }

    function refreshMatches(matches: LeafletMatch[] | null) {
        if (!matches) { setMatchSyncError(true); return }
        setMatchSyncError(false)
        setPendingMatches(matches)
    }

    useEffect(() => {
        if (!pendingMatches) return
        if (!result) { setPendingMatches(null); return }
        const updated = refreshLeafletOfferMatches(result.offers, pendingMatches)
        setSelected(previous => reconcileLeafletSelection(result.offers, updated, previous, manuallyChangedSelection.current))
        setResult(previous => previous ? {...previous, offers: refreshLeafletOfferMatches(previous.offers, pendingMatches)} : previous)
        setPendingMatches(null)
    }, [pendingMatches, result])

    function showPreviewPage(page: number) {
        setPreviewPage(page)
        if (window.matchMedia("(max-width: 1279px)").matches) {
            requestAnimationFrame(() => previewRef.current?.scrollIntoView({behavior: "smooth", block: "start"}))
        }
    }

    function toggle(index: number) {
        manuallyChangedSelection.current.add(index)
        setSelected(previous => {
            const next = new Set(previous)
            if (next.has(index)) next.delete(index)
            else next.add(index)
            return next
        })
    }

    function editOffer(index: number, update: Partial<LeafletOffer>) {
        setExpanded(previous => ({...previous, [index]: true}))
        if (update.matchedProductId === null && !manuallyChangedSelection.current.has(index)) {
            setSelected(previous => {
                const next = new Set(previous)
                next.delete(index)
                return next
            })
        }
        setResult(previous => previous && ({
            ...previous,
            offers: previous.offers.map((offer, i) => i === index ? {...offer, ...update} : offer),
        }))
    }

    const attentionCount = result?.offers.reduce((count, offer) => count + (getLeafletOfferAttention(offer).length ? 1 : 0), 0) ?? 0

    return (
        <section className="mb-6 space-y-4 rounded-2xl border bg-card p-4 sm:p-6" aria-labelledby="leaflet-import-title">
            <div className="space-y-1">
                <h2 id="leaflet-import-title" className="text-lg font-semibold">Import gazetki</h2>
                <p className="text-sm text-muted-foreground">Wybierz sklep i plik PDF, a następnie sprawdź propozycje przed zapisaniem promocji.</p>
            </div>
            <details ref={feedbackDetailsRef} className="rounded-xl border p-3 text-sm" onToggle={event => { if (event.currentTarget.open) void loadFeedbackSummary() }}>
                <summary className="cursor-pointer font-medium">Powtarzające się uwagi i poprawki</summary>
                <p className="mt-2 text-xs text-muted-foreground">Podsumowanie ostatnich 1000 uwag i poprawek. Uwagi AI są niezweryfikowane i nie zmieniają instrukcji analizy. Brak uwag nie potwierdza braku błędów.</p>
                {feedbackSummaryBusy && <p className="mt-2 text-muted-foreground">Wczytywanie…</p>}
                {feedbackSummaryError && <p className="mt-2 text-orange-500">Nie udało się wczytać uwag. Zamknij i otwórz sekcję ponownie.</p>}
                {!feedbackSummaryBusy && !feedbackSummaryError && feedbackSummary && <div className="mt-3 space-y-3">
                    {([['Uwagi AI', feedbackSummary.ai], ['Twoje poprawki', feedbackSummary.user]] as const).map(([label, items]) => <div key={label}>
                        <p className="font-medium">{label}</p>
                        {items.length ? <ul className="mt-1 space-y-2">{items.map(item => <li key={JSON.stringify([item.kind, item.label, item.store])} className="text-muted-foreground">
                            <span className="text-foreground">{item.label}: {item.count}</span>
                            <span className="block break-words text-xs">Ostatni przykład: {item.sourceName ? `${item.sourceName} — ` : ""}{item.latestDetail}{item.store ? ` (${item.store})` : ""}</span>
                        </li>)}</ul> : <p className="text-muted-foreground">Brak zapisanych pozycji.</p>}
                    </div>)}
                    {feedbackSummary.recent.length > 0 && <details className="rounded-lg border p-2">
                        <summary className="cursor-pointer font-medium">Ostatnie uwagi i poprawki</summary>
                        <ul className="mt-2 space-y-2">{feedbackSummary.recent.map((item, index) => <li key={index} className="break-words text-xs text-muted-foreground">
                            <span className="font-medium text-foreground">{item.source === "ai" ? "Uwaga AI" : "Twoja poprawka"}</span>
                            {item.sourceName ? ` · ${item.sourceName}` : ""}{item.store ? ` · ${item.store}` : ""}{item.page ? ` · str. ${item.page}` : ""}: {item.detail}
                        </li>)}</ul>
                    </details>}
                </div>}
            </details>

            <div className="space-y-3 rounded-xl border bg-muted/20 p-4">
                <label className="block text-sm font-medium">Sklep
                    <select className="ml-3 rounded-md border bg-background px-3 py-2" value={store} disabled={!!ignoreBusy} onChange={e => setStore(e.target.value)}>
                        {stores.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                </label>
                <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-lime-500/50 bg-lime-500/5 p-4 transition-colors hover:border-lime-400 hover:bg-lime-500/10 focus-within:ring-2 focus-within:ring-lime-400">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-lime-500/15 text-lime-500">{pdf ? <FileText size={20} /> : <Upload size={20} />}</span>
                    <span className="min-w-0 flex-1"><span className="block font-medium">{pdf ? "Zmień gazetkę" : "Wybierz gazetkę PDF"}</span><span className="block truncate text-xs text-muted-foreground">{pdf ? pdf.name : "Wybierz plik z urządzenia · maks. 45 MiB"}</span></span>
                    <input type="file" accept="application/pdf,.pdf" disabled={!!ignoreBusy} onChange={e => setPdf(e.target.files?.[0] || null)} className="sr-only" />
                </label>
                <div className="flex flex-wrap items-center gap-3">
                    <Button type="button" disabled={!pdf || busy || !!jobId || !!ignoreBusy || matchBusy} onClick={() => startAnalysis("free")}>{busy && analysisMode === "free" ? "Przesyłanie..." : "Analizuj gazetkę"}</Button>
                    <Button type="button" variant="outline" disabled={!pdf || busy || !!jobId || !!ignoreBusy || matchBusy} onClick={() => startAnalysis("paid")}>{busy && analysisMode === "paid" ? "Przesyłanie..." : "Analizuj gazetkę +"}</Button>
                    {jobId && jobStatus !== "failed" && <p className="text-sm text-muted-foreground">{jobStatus === "uploading" ? "Przesyłanie PDF do R2... Nie zamykaj strony przed zakończeniem przesyłania." : (jobStatus === "processing" ? "Analiza w toku..." : "Zadanie oczekuje...") + " Możesz wrócić na tym urządzeniu."}</p>}
                    {jobId && jobStatus !== "failed" && <Button type="button" variant="outline" disabled={cancelBusy || busy} onClick={cancelAnalysis}>{cancelBusy ? "Zatrzymywanie..." : "Zatrzymaj analizę"}</Button>}
                </div>
                <p className="text-xs text-muted-foreground">Analiza + używa płatnego Gemini 3.8 Flash. Każda część gazetki jest osobnym zapytaniem i może zostać rozliczona.</p>
                {jobId && jobStatus !== "failed" && <p className="text-xs text-muted-foreground">Zatrzymanie usuwa nieukończoną analizę i zapisany postęp. Zapytanie już wysłane do Gemini może zostać rozliczone.</p>}
                {jobStatus === "cancelled" && <p role="status" className="text-sm text-muted-foreground">Analiza zatrzymana. Wysłane wcześniej zapytanie do Gemini może zostać rozliczone.</p>}
                {jobId && jobStatus === "failed" && resumeExpiresAt !== null && <div className="space-y-2 rounded-lg border p-3">
                    <p className="text-sm text-muted-foreground">{now < resumeExpiresAt ? "PDF i wyniki ukończonych części zostaną zachowane przez 24 godziny od błędu. Ponowienie rozpocznie się od nieudanej części." : "Czas na ponowienie analizy minął."}</p>
                    <div className="flex flex-wrap gap-2">
                        {now < resumeExpiresAt && <Button type="button" disabled={resumeBusy} onClick={resumeAnalysis}>{resumeBusy ? "Przetwarzanie..." : analysisMode === "paid" ? "Ponów analizę + (płatna)" : "Ponów analizę"}</Button>}
                        <Button type="button" variant="outline" disabled={resumeBusy} onClick={discardAnalysis}>Odrzuć zapisany postęp</Button>
                    </div>
                </div>}
            </div>

            <LeafletMatchManager onChanged={refreshMatches} onBusyChange={setMatchBusy} />

            <details className="rounded-xl border p-4 text-sm">
                <summary className="cursor-pointer font-medium">Ignorowane produkty ({ignored.length})</summary>
                <p className="mt-2 text-muted-foreground">Ignorowana jest nazwa z gazetki także przy różnicach w wielkości liter, odstępach i przecinku oddzielającym słowa. Przywrócenie dotyczy kolejnych analiz.</p>
                {ignored.length === 0 ? <p className="mt-2 text-muted-foreground">Brak ignorowanych produktów.</p> :
                    <ul className="mt-3 space-y-2">{ignored.map(item => <li key={item.normalizedName} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2">
                        <span className="break-words">{item.sourceName}</span>
                        <Button type="button" size="sm" variant="outline" disabled={!!ignoreBusy} onClick={() => restoreIgnored(item)}>
                            <RotateCcw className="mr-1 size-4" />{ignoreBusy === "restore:" + item.normalizedName ? "Przywracanie..." : "Przywróć"}
                        </Button>
                    </li>)}</ul>}
            </details>

            {ignoreMessage && <p role="status" className="rounded-lg bg-lime-500/10 px-3 py-2 text-sm text-lime-500">{ignoreMessage}</p>}
            {ignoreError && <p role="alert" className="text-sm text-destructive">{ignoreError}</p>}
            {error && <div role="alert" className="space-y-2 rounded-xl border border-destructive/50 p-3 text-sm">
                <p className="whitespace-pre-wrap text-destructive">{error.split("\n\nDiagnostyka:\n")[0]}</p>
            </div>}

            {(busy || jobId || progress || error || result) && <details open={logsOpen} onToggle={e => setLogsOpen(e.currentTarget.open)} className="rounded-xl border p-4 text-sm">
                <summary className="cursor-pointer font-medium">Logi</summary>
                <p className="mt-2 text-muted-foreground">Etap: {jobStatus === "cancelled" ? "analiza zatrzymana" : progress?.stage ?? (busy ? "przesyłanie pliku" : jobId ? "oczekiwanie na uruchomienie" : "brak danych o przebiegu")}</p>
                <ol className="mt-3 space-y-2">
                    {(progress?.models.map(entry => entry.model) ?? (analysisMode === "paid" ? ["gemini-3.8-flash"] : freeModelNames)).map((name, index) => {
                        const entry = progress?.models[index]
                        const elapsed = entry?.startedAt != null ? Math.max(0, Math.floor(((entry.finishedAt ?? now) - entry.startedAt) / 1000)) : null
                        return <li key={index} className="rounded-lg border px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-medium">{index + 1}. {name} ({analysisMode === "paid" ? "płatny" : "darmowy"})</span>
                                <span>{entry ? modelStatus[entry.status] : jobId || busy ? "Oczekuje" : "Brak danych"}{elapsed !== null ? ` · ${elapsed} s` : ""}</span>
                            </div>
                            {entry?.detail && <p className="mt-1 break-words text-xs text-muted-foreground">{entry.detail}</p>}
                        </li>
                    })}
                </ol>
                {progress?.events.length ? <details className="mt-3">
                    <summary className="cursor-pointer text-muted-foreground">Przebieg zadania</summary>
                    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">{progress.events.join("\n")}</pre>
                </details> : !progress && error?.includes("\n\nDiagnostyka:\n") ? <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">{error.slice(error.indexOf("\n\nDiagnostyka:\n") + "\n\nDiagnostyka:\n".length)}</pre> : !progress && result?.diagnostics ? <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">{result.diagnostics.trace.join("\n")}</pre> : null}
            </details>}

            {result && <div className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                    <div>
                        <h3 className="text-lg font-semibold">Propozycje z gazetki</h3>
                        <p className="break-words text-sm text-muted-foreground">{result.store} · {result.source.name} · {result.offers.length} propozycji · zaznaczono {selected.size}</p>
                        <p className={attentionCount ? "text-sm font-medium text-orange-500" : "text-sm font-medium text-lime-500"} role="status">Wymaga uwagi: {attentionCount}</p>
                        {!!result.ignoredCount && <p className="text-xs text-muted-foreground">Pominięto ignorowane pozycje: {result.ignoredCount}.</p>}
                        {result.filterStats && <p className="text-xs text-muted-foreground">Filtr po analizie: wykluczone produkty: {result.filterStats.excluded}, duplikaty: {result.filterStats.duplicates}. Gemini mogło pominąć dodatkowe pozycje.</p>}
                    </div>
                    {result.offers.length > 0 && <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={!!ignoreBusy || matchBusy} onClick={() => {
                            const indices = result.offers.map((_, i) => i)
                            manuallyChangedSelection.current = new Set(indices)
                            setSelected(new Set(indices))
                        }}>Zaznacz wszystkie</Button>
                        <Button type="button" variant="outline" size="sm" disabled={!!ignoreBusy || matchBusy || attentionCount === 0} onClick={() => {
                            const indices = result.offers.flatMap((offer, i) => getLeafletOfferAttention(offer).length ? [i] : [])
                            indices.forEach(index => manuallyChangedSelection.current.add(index))
                            setSelected(previous => new Set([...previous, ...indices]))
                        }}>Zaznacz wymagające uwagi ({attentionCount})</Button>
                        <Button type="button" variant="outline" size="sm" disabled={!!ignoreBusy || matchBusy} onClick={() => {
                            manuallyChangedSelection.current = new Set(result.offers.map((_, i) => i))
                            setSelected(new Set())
                        }}>Odznacz wszystkie</Button>
                    </div>}
                </div>
                {!!result.errors?.length && <div role="alert" className="rounded-xl border border-orange-500 p-3 text-sm">
                    <strong>Analiza niepełna — nie udało się przeanalizować wszystkich stron.</strong>
                    <ul className="mt-2 list-inside list-disc">{result.errors.map((item, index) => <li key={index}>Strona {item.page}: {item.message}</li>)}</ul>
                </div>}
                {result.source.pageCount >= 20 && result.diagnostics?.pagesWithOffers !== undefined && result.diagnostics.pagesWithOffers * 10 <= result.source.pageCount && <p role="alert" className="rounded-xl border border-orange-500 p-3 text-sm">
                    Model zwrócił oferty z {result.diagnostics.pagesWithOffers} z {result.source.pageCount} stron PDF. Mała liczba stron z ofertami może oznaczać pominięcia, ale sama w sobie nie jest na to dowodem.
                </p>}
                <p className="text-sm text-muted-foreground">Sprawdź nazwy, dopasowania, warunki i daty z gazetką. AI może pominąć produkty lub strony.</p>
                {result.offers.length === 0 && <p className="rounded-xl border p-4 text-sm text-muted-foreground">Brak propozycji do wyświetlenia.</p>}

                <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
                <fieldset disabled={!!ignoreBusy || matchBusy} className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
                    {result.offers.map((offer, index) => {
                        const issues = getLeafletOfferAttention(offer)
                        const isExpanded = expanded[index] ?? issues.length > 0
                        const panelId = `leaflet-offer-${index}`
                        return <article key={index} className={"space-y-3 rounded-2xl border p-4 text-sm transition-colors " + (selected.has(index) ? "border-lime-500/60 bg-lime-500/5" : "bg-muted/20")}>
                        <div className="flex flex-wrap items-center gap-3">
                            <label className="flex cursor-pointer items-center gap-2 font-medium">
                                <input type="checkbox" className="size-4 accent-lime-500" checked={selected.has(index)} onChange={() => toggle(index)} />
                                Uwzględnij ofertę
                            </label>
                            <button type="button" aria-expanded={isExpanded} aria-controls={panelId} onClick={() => setExpanded(previous => ({...previous, [index]: !isExpanded}))} className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md p-1 text-left hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-lime-500">
                                <span className="min-w-0 break-words font-semibold">{offer.originalProductName ?? offer.productName} <span className="font-normal text-muted-foreground">· str. {offer.page}</span>{issues.length > 0 && <span className="ml-2 text-orange-500">Wymaga uwagi</span>}</span>
                                <ChevronDown aria-hidden="true" className={"size-4 shrink-0 transition-transform " + (isExpanded ? "rotate-180" : "")} />
                            </button>
                        </div>
                        <div id={panelId} hidden={!isExpanded} className="space-y-4">
                            {issues.length > 0 && <p className="text-orange-500">{issues.join(" · ")}</p>}
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" variant="outline" onClick={() => showPreviewPage(offer.page)}>Pokaż stronę {offer.page}</Button>
                                <Button type="button" size="sm" variant="outline" disabled={!offer.productName.trim()} onClick={() => ignoreOffer(index)}>
                                    <EyeOff className="mr-1 size-4" />{ignoreBusy === "offer:" + index ? "Zapisywanie..." : "Ignoruj produkt"}
                                </Button>
                            </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div className="min-w-0 rounded-xl border bg-background p-3">
                                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Nazwa z gazetki</p>
                                <p className="mt-1 break-words font-semibold">{offer.originalProductName ?? offer.productName}</p>
                            </div>
                            <div className={"min-w-0 rounded-xl border p-3 " + (offer.matchedProductName ? "border-lime-500/40 bg-lime-500/5" : "bg-background")}>
                                <p className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                    {offer.matchSource?.startsWith("remembered") ? <Check className="size-3.5 text-lime-500" /> : <Sparkles className="size-3.5 text-lime-500" />}
                                    {offer.matchSource === "rememberedVariant" ? "Zapamiętany wariant" : offer.matchSource === "remembered" ? "Zapamiętane dopasowanie" : offer.matchSource === "catalog" ? "Dopasowanie z katalogu" : "Propozycja AI"}
                                </p>
                                <p className="mt-1 break-words font-semibold">{offer.matchedGroupName ? "Grupa: " + offer.matchedGroupName : offer.matchedProductName || "Brak pewnego dopasowania"}</p>
                            </div>
                        </div>
                        {offer.matchUnavailable && <p className="text-sm text-orange-500">Propozycji nie ma w aktualnej bazie. Wybierz produkt ręcznie w następnym formularzu.</p>}
                        {!offer.matchedProductId && !offer.matchedGroupId && !offer.matchUnavailable && <p className="text-sm text-orange-500">Zaznacz ofertę i wybierz produkt w następnym formularzu.</p>}
                        {offer.groupRestricted && <p className="text-sm text-orange-500">Oferta może dotyczyć tylko wybranych produktów lub marek. Sprawdź gazetkę i wybierz właściwy produkt.</p>}
                        {offer.category === "niepewne" && <p className="text-sm text-orange-500">Nie udało się jednoznacznie ustalić kategorii produktu. Sprawdź ofertę przed uwzględnieniem.</p>}
                        <label className="block text-xs font-medium text-muted-foreground">Popraw nazwę produktu z gazetki
                            <input className="mt-1 w-full rounded-lg border bg-background p-2.5 text-sm text-foreground" value={offer.productName} onChange={e => editOffer(index, {productName: e.target.value, matchedProductId: null, matchedProductName: null, matchedGroupId: null, matchedGroupName: null, groupName: undefined, groupRestricted: false, groupVerified: false, matchUnavailable: false, matchConflict: undefined, matchSource: null, aiMatchedProductId: null, aiMatchedProductName: null, aiMatchUnavailable: false, aiMatchSource: null, aiMatchConflict: undefined})} />
                        </label>
                        <div className="grid grid-cols-2 gap-3">
                            <label className="text-xs font-medium text-muted-foreground">Od
                                <input className="mt-1 w-full min-w-0 rounded-lg border bg-background p-2.5 text-sm text-foreground" type="date" value={offer.startsAt ?? ""} onChange={e => editOffer(index, {startsAt: e.target.value || null})} />
                            </label>
                            <label className="text-xs font-medium text-muted-foreground">Do
                                <input className="mt-1 w-full min-w-0 rounded-lg border bg-background p-2.5 text-sm text-foreground" type="date" value={offer.endsAt ?? ""} onChange={e => editOffer(index, {endsAt: e.target.value || null})} />
                            </label>
                        </div>
                        {(offer.unit || offer.promotionDescription) && <div className="space-y-1 text-xs text-muted-foreground">
                            {offer.unit && <p>Jednostka z gazetki: {offer.unit}</p>}
                            {offer.promotionDescription && <p>Opis źródłowy: {offer.promotionDescription}</p>}
                        </div>}
                        {offer.warnings?.filter(warning => warning !== "Sprawdź ceny i daty względem gazetki. Daty mogą być wywnioskowane przez AI.").map((warning, i) => <p key={i} className="text-orange-500">{warning}</p>)}
                        </div>
                    </article>})}
                </fieldset>
                <aside ref={previewRef} className="space-y-2 rounded-2xl border bg-muted/20 p-4 xl:sticky xl:top-4 xl:self-start">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="font-semibold">Podgląd gazetki · strona {previewPage ?? 1}</h4>
                        {pdfPreviewUrl && pdf?.name === result.source.name && <a className="text-sm text-lime-500 underline" href={pdfPreviewUrl + "#page=" + (previewPage ?? 1)} target="_blank" rel="noopener noreferrer">Otwórz PDF</a>}
                    </div>
                    {pdfPreviewUrl && pdf?.name === result.source.name ? <>
                        <iframe key={pdfPreviewUrl + ":" + (previewPage ?? 1)} title={"Gazetka, strona " + (previewPage ?? 1)} src={pdfPreviewUrl + "#page=" + (previewPage ?? 1)} className="h-[60vh] w-full rounded-lg border bg-white" />
                        <p className="text-xs text-muted-foreground">Na telefonie podgląd zależy od przeglądarki. Jeśli jest pusty, użyj „Otwórz PDF”.</p>
                    </> : <p className="text-sm text-muted-foreground">Aby zobaczyć stronę, wybierz powyżej ten sam plik PDF, z którego pochodzą wyniki.</p>}
                </aside>
                </div>
                {matchSyncError && <p role="alert" className="text-sm text-destructive">Nie udało się odświeżyć dopasowań. Zamknij i otwórz listę zapamiętanych dopasowań, zanim dodasz oferty.</p>}
                <Button type="button" disabled={!selected.size || !!ignoreBusy || matchBusy || matchSyncError} onClick={() => {
                    onImport(result, result.offers.filter((_, i) => selected.has(i)))
                    setResult(null)
                    setSelected(new Set())
                    manuallyChangedSelection.current.clear()
                    setExpanded({})
                }}>Dodaj do formularza ({selected.size})</Button>
            </div>}
        </section>
    )
}
