"use client"

import { useEffect, useState } from "react"
import { Controller, FormProvider, useFieldArray, useForm, useFormContext, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { ChevronDown, Plus, Trash2 } from "lucide-react"
import type { Id } from "@gotujto/convex/_generated/dataModel"
import { dealSchema, dealsFormSchema, type DealsFormValues } from "@/lib/schemas/deals"
import {InputController} from "@/components/controllers";
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import ProductInputController from "@/components/controllers/ProductInputController";
import {addDealsAction, listPromotionGroupsAction, rememberLeafletProductAction} from "@/app/actions";
import LeafletImport, {type LeafletOffer, type LeafletResult} from "./LeafletImport"
import {stores} from "@gotujto/shared/data/stableData"

function toDateTimeLocalValue(date: Date) {
    const timezoneOffset = date.getTimezoneOffset() * 60_000
    return new Date(date.getTime() - timezoneOffset).toISOString().slice(0, 16)
}

function createInitialDeal(): DealsFormValues["deals"][number] {
    const startsAt = new Date()
    startsAt.setHours(0, 0, 0, 0)
    const endsAt = new Date(startsAt)

    endsAt.setDate(endsAt.getDate() + 7)

    return {
        productId: "" as Id<"products">,
        groupId: "",
        store: "Lidl",
        promotionDescription: "",
        startsAt: toDateTimeLocalValue(startsAt),
        endsAt: toDateTimeLocalValue(endsAt),
    }
}

function DealDateController({name, label}: {name: `deals.${number}.startsAt` | `deals.${number}.endsAt`; label: string}) {
    const {control} = useFormContext<DealsFormValues>()
    return <Controller control={control} name={name} render={({field, fieldState}) => (
        <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={name}>{label}</FieldLabel>
            <Input {...field} id={name} type="date" value={field.value?.slice(0, 10) ?? ""}
                   onChange={event => field.onChange(event.target.value ? `${event.target.value}T00:00` : "")}
                   aria-invalid={fieldState.invalid} />
            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
    )} />
}

export default function DealsForm() {
    const [initialValues] = useState<DealsFormValues>(() => ({deals: [createInitialDeal()]}))
    const [submitError, setSubmitError] = useState<string | null>(null)
    const [submitSuccess, setSubmitSuccess] = useState<string | null>(null)
    const [sourceOffers, setSourceOffers] = useState<(LeafletOffer | null)[]>([null])
    const [manualCorrections, setManualCorrections] = useState<Record<string, {baseline: string | null; productId: string}>>({})
    const [savingMatch, setSavingMatch] = useState<string | null>(null)
    const [matchMessages, setMatchMessages] = useState<Record<string, {ok: boolean; message: string} | undefined>>({})
    const [bulkStore, setBulkStore] = useState<DealsFormValues["deals"][number]["store"] | "">("")
    const [expandedDeals, setExpandedDeals] = useState<Record<string, boolean>>({})
    const [productLabels, setProductLabels] = useState<Record<string, string>>({})
    const [groups, setGroups] = useState<{id: string; name: string; productCount: number}[]>([])
    const [groupsError, setGroupsError] = useState(false)

    useEffect(() => {
        let active = true
        listPromotionGroupsAction().then(result => { if (active) setGroups(result) }).catch(() => { if (active) setGroupsError(true) })
        return () => { active = false }
    }, [])

    const form = useForm<DealsFormValues>({
        resolver: zodResolver(dealsFormSchema),
        defaultValues: initialValues,
    })

    const { fields, append, remove, replace } = useFieldArray({
        control: form.control,
        name: "deals",
    })
    const watchedDeals = useWatch({control: form.control, name: "deals"}) ?? []
    const needsAttention = fields.map((_, index) => !dealSchema.safeParse(watchedDeals[index]).success)
    const attentionCount = needsAttention.filter(Boolean).length

    async function onSubmit(values: DealsFormValues) {
        setSubmitError(null)
        setSubmitSuccess(null)
        try {
            const metadata = fields.map((field, index) => {
                const sourceName = sourceOffers[index]?.originalProductName ?? sourceOffers[index]?.productName
                const correction = manualCorrections[field.id]
                return {sourceName, correctedProductId: correction?.productId === values.deals[index]?.productId && !values.deals[index]?.groupId ? correction.productId : undefined, correctedProductName: productLabels[field.id], originalStartsAt: sourceOffers[index]?.originalStartsAt, originalEndsAt: sourceOffers[index]?.originalEndsAt}
            })
            const response = await addDealsAction(values, metadata);
            if (!response.success || !("inserted" in response)) {
                setSubmitError(response.error ?? "Nie udalo sie dodac promocji.")
                return
            }
            form.reset({
                deals: [createInitialDeal()],
            })
            setSourceOffers([null])
            setExpandedDeals({})
            setProductLabels({})
            setManualCorrections({})
            const learningMessage = response.learningError ? " Nie udało się zapamiętać poprawek." : response.learningConflicts?.length
                ? ` Nie nadpisano istniejących dopasowań: ${response.learningConflicts.join(", ")}.` : response.learned ? ` Zapamiętano poprawki: ${response.learned}.` : ""
            setSubmitSuccess(`Dodano promocje: ${response.inserted}. Pominięto istniejące oferty: ${response.skipped}${response.skipped ? " (pozostały bez zmian)" : ""}.${learningMessage}${response.feedbackError ? " Nie udało się zapisać informacji o poprawkach w rejestrze." : ""}`)
        } catch (error) {
            setSubmitError(error instanceof Error ? error.message : "Nie udało się dodać promocji.")
        }
    }

    async function rememberMatch(index: number, rowId: string) {
        const sourceName = sourceOffers[index]?.productName?.trim()
        const productId = form.getValues("deals")[index]?.productId
        if (!sourceName || !productId) {
            setMatchMessages(previous => ({...previous, [rowId]: {ok: false, message: "Najpierw wybierz produkt z bazy."}}))
            return
        }
        setSavingMatch(rowId)
        setMatchMessages(previous => ({...previous, [rowId]: undefined}))
        try {
            const saved = await rememberLeafletProductAction(sourceName, productId as Id<"products">)
            setMatchMessages(previous => ({...previous, [rowId]: {ok: true, message: "Zapamiętano: " + sourceName + " → " + saved.productName}}))
        } catch {
            setMatchMessages(previous => ({...previous, [rowId]: {ok: false, message: "Nie udało się zapamiętać dopasowania. Sprawdź, czy produkt istnieje."}}))
        } finally {
            setSavingMatch(null)
        }
    }

    function importOffers(result: LeafletResult, offers: LeafletOffer[]) {
        const imported = offers.map(offer => ({
            productId: (!offer.matchUnavailable && offer.matchedProductId || "") as Id<"products">,
            groupId: offer.matchedGroupId ?? "",
            store: result.store,
            promotionDescription: offer.promotionDescription ?? "",
            startsAt: offer.startsAt ? `${offer.startsAt}T00:00` : "",
            endsAt: offer.endsAt ? `${offer.endsAt}T00:00` : "",
        }))
        if (fields.length === 1 && !form.formState.isDirty && sourceOffers[0] === null) {
            replace(imported)
            setSourceOffers(offers)
        } else {
            append(imported)
            setSourceOffers(previous => [...previous, ...offers])
        }
        setSubmitSuccess(null)
    }

    return (
        <div>
            <header className="mb-6">
                <h1 className="text-2xl font-semibold tracking-tight">Dodaj promocje</h1>
                <p className="mt-1 text-sm text-muted-foreground">Dodaj jednocześnie kilka promocji na produkty.</p>
            </header>
            <LeafletImport onImport={importOffers} />
            <FormProvider {...form}>
                <form onSubmit={form.handleSubmit(onSubmit, () => {
                    setExpandedDeals(previous => {
                        const next = {...previous}
                        fields.forEach((field, index) => { if (!dealSchema.safeParse(form.getValues(`deals.${index}`)).success) next[field.id] = true })
                        return next
                    })
                })} className="space-y-6">
                    <div className="space-y-3 rounded-xl border bg-muted/20 p-4">
                        <div>
                            <label htmlFor="bulk-store" className="text-sm font-medium">Zmień sklep dla wszystkich promocji</label>
                            <p className="mt-1 text-sm text-muted-foreground">Zmiana dotyczy wszystkich pozycji w formularzu i zostanie zapisana dopiero po dodaniu promocji.</p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <select id="bulk-store" value={bulkStore} onChange={event => setBulkStore(stores.find(store => store === event.target.value) ?? "")} className="min-h-10 min-w-48 rounded-md border bg-background px-3 text-sm" disabled={form.formState.isSubmitting}>
                                <option value="">Wybierz sklep</option>
                                {stores.map(store => <option key={store} value={store}>{store}</option>)}
                            </select>
                            <Button type="button" variant="outline" disabled={!bulkStore || form.formState.isSubmitting} onClick={() => {
                                if (!bulkStore) return
                                form.getValues("deals").forEach((_, index) => form.setValue(`deals.${index}.store`, bulkStore, {shouldDirty: true, shouldValidate: true}))
                            }}>Zastosuj do wszystkich ({fields.length})</Button>
                        </div>
                    </div>
                    <p className="text-sm font-medium" role="status">Produkty wymagające uwagi: {attentionCount}</p>
                    <div className="space-y-4">
                        {fields.map((deal, index) => {
                            const expanded = expandedDeals[deal.id] ?? needsAttention[index]
                            const detailsId = `deal-details-${deal.id}`
                            const sourceName = sourceOffers[index]?.originalProductName ?? sourceOffers[index]?.productName
                            const productName = watchedDeals[index]?.groupId
                                ? groups.find(group => group.id === watchedDeals[index]?.groupId)?.name ?? sourceOffers[index]?.matchedGroupName
                                : watchedDeals[index]?.productId ? (productLabels[deal.id] || sourceOffers[index]?.matchedProductName) : undefined
                            return (
                            <Card key={deal.id} size={expanded ? "default" : "sm"}>
                                <CardHeader className="flex flex-row items-start justify-between gap-4">
                                    <div className="min-w-0 flex-1 space-y-1">
                                        <button type="button" aria-expanded={expanded} aria-controls={detailsId}
                                                onClick={() => setExpandedDeals(previous => ({...previous, [deal.id]: !expanded}))}
                                                className="flex w-full items-center gap-2 text-left">
                                            <ChevronDown className={`size-4 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`} />
                                            <span className="min-w-0 flex-1 text-lg font-medium">
                                                {sourceName ?? productName ?? `Promocja ${index + 1}`}
                                                {sourceName && productName && sourceName.toLocaleLowerCase("pl-PL") !== productName.toLocaleLowerCase("pl-PL") && <span className="text-sm font-normal text-muted-foreground"> → {productName}</span>}
                                            </span>
                                            <span className={needsAttention[index] ? "text-xs font-medium text-orange-500" : "text-xs text-muted-foreground"}>{needsAttention[index] ? "Wymaga uwagi" : "Uzupełniono"}</span>
                                        </button>
                                        {expanded && <>
                                        {sourceOffers[index]?.warnings?.map((warning, warningIndex) => <p key={warningIndex} className="text-sm text-orange-400">{warning}</p>)}
                                        <CardDescription>{sourceOffers[index] ? "Oryginalna nazwa z gazetki, str. " + sourceOffers[index]?.page + ": " + (sourceOffers[index]?.originalProductName ?? sourceOffers[index]?.productName) + (sourceOffers[index]?.unit ? " (" + sourceOffers[index]?.unit + ")" : "") : "Wybierz produkt i uzupełnij dane promocji."}</CardDescription>
                                        {sourceOffers[index] && <p className="text-sm"><span className="font-medium">{sourceOffers[index]?.matchedGroupName ? "Grupa: " : sourceOffers[index]?.matchSource === "rememberedVariant" ? "Zapamiętany wariant: " : sourceOffers[index]?.matchSource === "remembered" ? "Zapamiętane dopasowanie: " : sourceOffers[index]?.matchSource === "ai" ? "Propozycja AI: " : sourceOffers[index]?.matchSource === "catalog" ? "Dopasowanie z katalogu: " : "Wybrany produkt: "}</span>{sourceOffers[index]?.matchedGroupName || sourceOffers[index]?.matchedProductName || "brak pewnego dopasowania"}</p>}
                                        {sourceOffers[index]?.groupRestricted && <p className="text-sm text-orange-400">Oferta ograniczona do wybranych produktów lub marek — sprawdź gazetkę i wybierz właściwy produkt.</p>}
                                        {sourceOffers[index]?.matchUnavailable && <p className="text-sm text-orange-400">Propozycja nie jest dostępna w aktualnej bazie — wybierz produkt ręcznie.</p>}
                                        </>}
                                    </div>
                                    <Button type="button"
                                            variant="ghost"
                                            size="icon"
                                            disabled={fields.length === 1}
                                            onClick={() => { remove(index); setSourceOffers(previous => previous.filter((_, i) => i !== index)) }}
                                            aria-label={`Usuń promocję ${index + 1}`}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </CardHeader>
                                <CardContent id={detailsId} hidden={!expanded}>
                                    <FieldGroup>
                                        <div className="grid gap-4 sm:grid-cols-2">
                                            <label className="space-y-2 text-sm font-medium">Zakres promocji
                                                <select className="min-h-10 w-full rounded-md border bg-background px-3" value={watchedDeals[index]?.groupId ?? ""} onChange={event => {
                                                    form.setValue(`deals.${index}.groupId`, event.target.value, {shouldDirty: true, shouldValidate: true})
                                                    if (event.target.value) form.setValue(`deals.${index}.productId`, "", {shouldDirty: true, shouldValidate: true})
                                                }}>
                                                    <option value="">Pojedynczy produkt</option>
                                                    {!sourceOffers[index]?.groupRestricted && groups.filter(group => group.productCount > 0).map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                                                </select>
                                                {groupsError && <span className="block text-orange-500">Nie udało się pobrać grup produktów.</span>}
                                            </label>
                                            {!watchedDeals[index]?.groupId &&
                                            <ProductInputController name={`deals.${index}.productId`}
                                                                    label="Produkt"
                                                                    initialProductName={sourceOffers[index]?.matchedProductName || sourceOffers[index]?.productName}
                                                                    onProductSelect={productId => {
                                                                        const source = sourceOffers[index]
                                                                        if (!source) return
                                                                        setManualCorrections(previous => {
                                                                            const baseline = previous[deal.id] ? previous[deal.id].baseline : source.matchedProductId ?? null
                                                                            const next = {...previous}
                                                                            if (baseline === productId) delete next[deal.id]
                                                                            else next[deal.id] = {baseline, productId}
                                                                            return next
                                                                        })
                                                                    }}
                                                                    onProductNameChange={productName => {
                                                                        setMatchMessages(previous => ({...previous, [deal.id]: undefined}))
                                                                        const productId = form.getValues(`deals.${index}.productId`)
                                                                        setProductLabels(previous => ({...previous, [deal.id]: productId ? productName : ""}))
                                                                        if (productId) setSourceOffers(previous => previous.map((offer, i) => i === index && offer
                                                                            ? {...offer, matchedProductId: productId, matchedProductName: productName, matchUnavailable: false, matchSource: null}
                                                                            : offer))
                                                                    }}
                                            />}
                                            <InputController name={`deals.${index}.store` as const}
                                                             label="Sklep"
                                                             placeholder="np. Lidl"
                                            />
                                        </div>
                                        {sourceOffers[index] && !watchedDeals[index]?.groupId && <div className="space-y-1">
                                            <Button type="button" variant="outline" disabled={savingMatch !== null} onClick={() => rememberMatch(index, deal.id)}>
                                                {savingMatch === deal.id ? "Zapisywanie..." : "Zapamiętaj to dopasowanie"}
                                            </Button>
                                            <p className="text-xs text-muted-foreground">Zapamiętywana nazwa: {sourceOffers[index]?.productName}</p>
                                            {matchMessages[deal.id] && <p role="status" className={matchMessages[deal.id]?.ok ? "text-sm text-green-500" : "text-sm text-destructive"}>{matchMessages[deal.id]?.message}</p>}
                                        </div>}
                                        <div>
                                            <InputController name={`deals.${index}.promotionDescription` as const}
                                                             label="Opis promocji"
                                                             placeholder="np. 2 + 1 gratis"
                                            />
                                        </div>
                                        <div className="grid gap-4 sm:grid-cols-2">
                                            <DealDateController name={`deals.${index}.startsAt` as const}
                                                                label="Promocja od"
                                            />
                                            <DealDateController name={`deals.${index}.endsAt` as const}
                                                                label="Promocja do (włącznie)"
                                            />
                                        </div>
                                    </FieldGroup>
                                </CardContent>
                            </Card>
                        )})}
                    </div>
                    <Button type="button"
                            variant="outline"
                            className="w-full"
                            onClick={() => { append(createInitialDeal()); setSourceOffers(previous => [...previous, null]) }}
                    >
                        <Plus className="size-4" />
                        Dodaj kolejną promocję
                    </Button>
                    {submitError && (
                        <p role="alert" className="text-sm text-destructive">
                            {submitError}
                        </p>
                    )}
                    {submitSuccess && (
                        <p role="status" className="text-sm text-green-600">
                            {submitSuccess}
                        </p>
                    )}
                    <Button type="submit"
                            className="w-full"
                            disabled={form.formState.isSubmitting}
                    >
                        {form.formState.isSubmitting ? "Zapisywanie..." : `Dodaj promocje (${fields.length})`}
                    </Button>
                </form>
            </FormProvider>
        </div>
    )
}
