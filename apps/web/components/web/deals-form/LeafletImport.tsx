"use client"

import {useEffect, useRef, useState} from "react"
import type {Id} from "@gotujto/convex/_generated/dataModel"
import {createLeafletUploadAction, startLeafletAnalysisAction, getLeafletAnalysisAction, listIgnoredLeafletProductsAction, ignoreLeafletProductAction, restoreLeafletProductAction} from "@/app/actions"
import {filterIgnoredLeafletOffers, refreshLeafletOfferMatches, remapSelectedLeafletOffers} from "@gotujto/convex/lib/leafletProductMatch"
import {MAX_LEAFLET_BYTES} from "@gotujto/convex/lib/leafletLimits"
import {Check, EyeOff, FileText, RotateCcw, Sparkles, Upload} from "lucide-react"
import {z} from "zod"
import {stores} from "@gotujto/shared/data/stableData"
import {Button} from "@/components/ui/button"
import LeafletMatchManager, {type LeafletMatch} from "./LeafletMatchManager"

const nullablePrice = z.number().positive().finite().nullable()
const offerSchema = z.object({
    page: z.number().int().positive(),
    productName: z.string().trim().min(1).max(300),
    originalProductName: z.string().trim().min(1).max(300).optional(),
    matchedProductId: z.string().nullable().optional(),
    matchedProductName: z.string().nullable().optional(),
    matchUnavailable: z.boolean().optional(),
    matchSource: z.enum(["remembered", "rememberedVariant", "ai"]).nullable().optional(),
    aiMatchedProductId: z.string().nullable().optional(),
    aiMatchedProductName: z.string().nullable().optional(),
    aiMatchUnavailable: z.boolean().optional(),
    dealPrice: nullablePrice,
    regularPrice: nullablePrice,
    promotionDescription: z.string().nullable(),
    startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    endsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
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
    filterStats: z.object({excluded: z.number().int().nonnegative(), missingRegularPrice: z.number().int().nonnegative(), duplicates: z.number().int().nonnegative()}).optional(),
})

const progressSchema = z.object({
    stage: z.string(),
    models: z.array(z.object({
        model: z.string(),
        status: z.enum(["waiting", "running", "success", "failed", "skipped"]),
        startedAt: z.number().nullable(),
        finishedAt: z.number().nullable(),
        detail: z.string(),
    })).length(4),
    events: z.array(z.string()).max(30),
})
type LeafletProgress = z.infer<typeof progressSchema>
const modelNames = ["gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.1-flash-lite"]
const modelStatus = {waiting: "Oczekuje", running: "W trakcie", success: "Zakończono", failed: "Błąd", skipped: "Nie uruchomiono"} as const

export type LeafletOffer = z.infer<typeof offerSchema>
export type LeafletResult = z.infer<typeof resultSchema>

export default function LeafletImport({onImport}: {onImport: (result: LeafletResult, offers: LeafletOffer[]) => void}) {
    const [result, setResult] = useState<LeafletResult | null>(null)
    const [selected, setSelected] = useState<Set<number>>(new Set())
    const [error, setError] = useState<string | null>(null)
    const [pdf, setPdf] = useState<File | null>(null)
    const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
    const [previewPage, setPreviewPage] = useState<number | null>(null)
    const [matchSyncError, setMatchSyncError] = useState(false)
    const [matchBusy, setMatchBusy] = useState(false)
    const previewRef = useRef<HTMLElement | null>(null)
    const [store, setStore] = useState<string>(stores[0])
    const [jobId, setJobId] = useState<string | null>(null)
    const [jobStatus, setJobStatus] = useState<string | null>(null)
    const [progress, setProgress] = useState<LeafletProgress | null>(null)
    const [logsOpen, setLogsOpen] = useState(true)
    const [now, setNow] = useState(() => Date.now())
    const [busy, setBusy] = useState(false)
    const [ignored, setIgnored] = useState<{sourceName: string; normalizedName: string}[]>([])
    const [ignoreBusy, setIgnoreBusy] = useState<string | null>("load")
    const [ignoreMessage, setIgnoreMessage] = useState<string | null>(null)
    const [ignoreError, setIgnoreError] = useState<string | null>(null)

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
            try {
                const job = await getLeafletAnalysisAction(jobId!)
                if (!active) return
                if (!job) throw new Error("Nie znaleziono zadania analizy.")
                setJobStatus(job.status)
                if (job.progressJson) {
                    try {
                        const parsedProgress = progressSchema.safeParse(JSON.parse(job.progressJson))
                        if (parsedProgress.success) setProgress(parsedProgress.data)
                    } catch { /* Older jobs can have no compatible progress data. */ }
                }
                if (job.status === "complete") {
                    const parsed = resultSchema.safeParse(JSON.parse(job.resultJson || ""))
                    if (!parsed.success) throw new Error("AI zwróciło dane w nieprawidłowym formacie. Nie zapisano promocji.")
                    setResult(parsed.data)
                    setMatchSyncError(false)
                    setPreviewPage(parsed.data.offers[0]?.page ?? 1)
                    setSelected(new Set())
                    localStorage.removeItem("gotujto-leaflet-job")
                    setJobId(null)
                    return
                }
                if (job.status === "failed") throw new Error(job.error || "Analiza nie powiodła się.")
                timer = setTimeout(poll, 2000)
            } catch (err) {
                if (!active) return
                setError(err instanceof Error ? err.message : "Nie udało się sprawdzić analizy.")
                localStorage.removeItem("gotujto-leaflet-job")
                setJobId(null)
            }
        }
        void poll()
        return () => { active = false; clearTimeout(timer) }
    }, [jobId])

    async function startAnalysis() {
        if (!pdf || busy || jobId) return
        if (!pdf.name.toLowerCase().endsWith(".pdf") || pdf.size <= 0 || pdf.size > MAX_LEAFLET_BYTES) {
            setError("Wybierz plik PDF o rozmiarze maksymalnie 45 MiB.")
            return
        }
        setBusy(true); setError(null); setResult(null); setProgress(null)
        try {
            const url = await createLeafletUploadAction()
            const uploaded = await fetch(url, {method: "POST", headers: {"Content-Type": "application/pdf"}, body: pdf})
            if (!uploaded.ok) throw new Error("Nie udało się przesłać pliku.")
            const {storageId} = await uploaded.json() as {storageId: Id<"_storage">}
            const id = await startLeafletAnalysisAction(storageId, pdf.name, store)
            localStorage.setItem("gotujto-leaflet-job", id)
            setJobId(id); setJobStatus("queued")
        } catch (err) { setError(err instanceof Error ? err.message : "Nie udało się uruchomić analizy.") }
        finally { setBusy(false) }
    }

    async function ignoreOffer(index: number) {
        if (!result || ignoreBusy) return
        const name = result.offers[index]?.productName.trim()
        if (!name) return
        setIgnoreBusy("offer:" + index); setIgnoreError(null); setIgnoreMessage(null)
        try {
            const item = await ignoreLeafletProductAction(name)
            const filtered = filterIgnoredLeafletOffers(result.offers, new Set([item.normalizedName]))
            const count = result.offers.length - filtered.offers.length
            setIgnored(previous => [...previous.filter(existing => existing.normalizedName !== item.normalizedName), item])
            setResult(previous => previous ? {...previous, offers: filtered.keptIndices.map(i => previous.offers[i]), ignoredCount: (previous.ignoredCount ?? 0) + count} : previous)
            setSelected(previous => remapSelectedLeafletOffers(previous, filtered.keptIndices))
            setIgnoreMessage("Zapamiętano: „" + item.sourceName + "” będzie pomijany w kolejnych analizach.")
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
        setResult(previous => previous ? {...previous, offers: refreshLeafletOfferMatches(previous.offers, matches)} : previous)
    }

    function showPreviewPage(page: number) {
        setPreviewPage(page)
        if (window.matchMedia("(max-width: 1279px)").matches) {
            requestAnimationFrame(() => previewRef.current?.scrollIntoView({behavior: "smooth", block: "start"}))
        }
    }

    function toggle(index: number) {
        setSelected(previous => {
            const next = new Set(previous)
            if (next.has(index)) next.delete(index)
            else next.add(index)
            return next
        })
    }

    function editOffer(index: number, update: Partial<LeafletOffer>) {
        setResult(previous => previous && ({
            ...previous,
            offers: previous.offers.map((offer, i) => i === index ? {...offer, ...update} : offer),
        }))
    }

    return (
        <section className="mb-6 space-y-4 rounded-2xl border bg-card p-4 sm:p-6" aria-labelledby="leaflet-import-title">
            <div className="space-y-1">
                <h2 id="leaflet-import-title" className="text-lg font-semibold">Import gazetki</h2>
                <p className="text-sm text-muted-foreground">Wybierz sklep i plik PDF, a następnie sprawdź propozycje przed zapisaniem promocji.</p>
            </div>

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
                    <Button type="button" disabled={!pdf || busy || !!jobId || !!ignoreBusy || matchBusy} onClick={startAnalysis}>{busy ? "Przesyłanie..." : "Analizuj gazetkę"}</Button>
                    {jobId && <p className="text-sm text-muted-foreground">{jobStatus === "processing" ? "Analiza w toku..." : "Zadanie oczekuje..."} Możesz wrócić na tym urządzeniu.</p>}
                </div>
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
                <p className="mt-2 text-muted-foreground">Etap: {progress?.stage ?? (busy ? "przesyłanie pliku" : jobId ? "oczekiwanie na uruchomienie" : "brak danych o przebiegu")}</p>
                <ol className="mt-3 space-y-2">
                    {modelNames.map((name, index) => {
                        const entry = progress?.models[index]
                        const elapsed = entry?.startedAt != null ? Math.max(0, Math.floor(((entry.finishedAt ?? now) - entry.startedAt) / 1000)) : null
                        return <li key={index} className="rounded-lg border px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-medium">{index + 1}. {name}{index === 3 ? " (płatny)" : " (darmowy)"}</span>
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
                        {!!result.ignoredCount && <p className="text-xs text-muted-foreground">Pominięto ignorowane pozycje: {result.ignoredCount}.</p>}
                        {result.filterStats && <p className="text-xs text-muted-foreground">Filtr po analizie: wykluczone produkty: {result.filterStats.excluded}, brak ceny regularnej lub możliwości jej oszacowania: {result.filterStats.missingRegularPrice}, duplikaty: {result.filterStats.duplicates}. Gemini mogło pominąć dodatkowe pozycje.</p>}
                    </div>
                    {result.offers.length > 0 && <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={!!ignoreBusy} onClick={() => setSelected(new Set(result.offers.map((_, i) => i)))}>Zaznacz wszystkie</Button>
                        <Button type="button" variant="outline" size="sm" disabled={!!ignoreBusy} onClick={() => setSelected(new Set())}>Odznacz wszystkie</Button>
                    </div>}
                </div>
                {!!result.errors?.length && <div role="alert" className="rounded-xl border border-orange-500 p-3 text-sm">
                    <strong>Analiza niepełna — nie udało się przeanalizować wszystkich stron.</strong>
                    <ul className="mt-2 list-inside list-disc">{result.errors.map((item, index) => <li key={index}>Strona {item.page}: {item.message}</li>)}</ul>
                </div>}
                {result.source.pageCount >= 20 && result.diagnostics?.pagesWithOffers !== undefined && result.diagnostics.pagesWithOffers * 10 <= result.source.pageCount && <p role="alert" className="rounded-xl border border-orange-500 p-3 text-sm">
                    Model zwrócił oferty z {result.diagnostics.pagesWithOffers} z {result.source.pageCount} stron według własnego odczytu. Sprawdź gazetkę: mała liczba stron z ofertami może oznaczać pominięcia, ale sama w sobie nie jest na to dowodem.
                </p>}
                <p className="text-sm text-muted-foreground">Sprawdź nazwy, dopasowania, ceny i daty z gazetką. AI może pominąć produkty lub strony.</p>
                {result.offers.length === 0 && <p className="rounded-xl border p-4 text-sm text-muted-foreground">Brak propozycji do wyświetlenia.</p>}

                <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
                <fieldset disabled={!!ignoreBusy || matchBusy} className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
                    {result.offers.map((offer, index) => <article key={index} className={"space-y-4 rounded-2xl border p-4 text-sm transition-colors " + (selected.has(index) ? "border-lime-500/60 bg-lime-500/5" : "bg-muted/20")}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="flex cursor-pointer items-center gap-2 font-medium">
                                <input type="checkbox" className="size-4 accent-lime-500" checked={selected.has(index)} onChange={() => toggle(index)} />
                                Uwzględnij ofertę <span className="text-muted-foreground">· str. {offer.page}</span>
                            </label>
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" variant="outline" onClick={() => showPreviewPage(offer.page)}>Pokaż stronę {offer.page}</Button>
                                <Button type="button" size="sm" variant="outline" disabled={!offer.productName.trim()} onClick={() => ignoreOffer(index)}>
                                    <EyeOff className="mr-1 size-4" />{ignoreBusy === "offer:" + index ? "Zapisywanie..." : "Ignoruj produkt"}
                                </Button>
                            </div>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div className="min-w-0 rounded-xl border bg-background p-3">
                                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Nazwa z gazetki</p>
                                <p className="mt-1 break-words font-semibold">{offer.originalProductName ?? offer.productName}</p>
                            </div>
                            <div className={"min-w-0 rounded-xl border p-3 " + (offer.matchedProductName ? "border-lime-500/40 bg-lime-500/5" : "bg-background")}>
                                <p className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                    {offer.matchSource?.startsWith("remembered") ? <Check className="size-3.5 text-lime-500" /> : <Sparkles className="size-3.5 text-lime-500" />}
                                    {offer.matchSource === "rememberedVariant" ? "Zapamiętany wariant" : offer.matchSource === "remembered" ? "Zapamiętane dopasowanie" : "Propozycja AI"}
                                </p>
                                <p className="mt-1 break-words font-semibold">{offer.matchedProductName || "Brak pewnego dopasowania"}</p>
                            </div>
                        </div>
                        {offer.matchUnavailable && <p className="text-sm text-orange-500">Propozycji nie ma w aktualnej bazie. Wybierz produkt ręcznie w następnym formularzu.</p>}
                        <label className="block text-xs font-medium text-muted-foreground">Popraw nazwę produktu z gazetki
                            <input className="mt-1 w-full rounded-lg border bg-background p-2.5 text-sm text-foreground" value={offer.productName} onChange={e => editOffer(index, {productName: e.target.value, matchedProductId: null, matchedProductName: null, matchUnavailable: false, matchSource: null, aiMatchedProductId: null, aiMatchedProductName: null, aiMatchUnavailable: false})} />
                        </label>
                        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                            <label className="text-xs font-medium text-muted-foreground">Cena promocyjna (zł)
                                <input className="mt-1 w-full rounded-lg border bg-background p-2.5 text-sm text-foreground" type="number" min="0.01" step="0.01" value={offer.dealPrice ?? ""} onChange={e => editOffer(index, {dealPrice: e.target.value === "" ? null : e.target.valueAsNumber})} />
                            </label>
                            <label className="text-xs font-medium text-muted-foreground">Cena regularna (zł)
                                <input className="mt-1 w-full rounded-lg border bg-background p-2.5 text-sm text-foreground" type="number" min="0.01" step="0.01" value={offer.regularPrice ?? ""} onChange={e => editOffer(index, {regularPrice: e.target.value === "" ? null : e.target.valueAsNumber})} />
                            </label>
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
                    </article>)}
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
                }}>Dodaj do formularza ({selected.size})</Button>
            </div>}
        </section>
    )
}
