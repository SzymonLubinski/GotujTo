"use client"

import { useState } from "react"
import { FormProvider, useFieldArray, useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Plus, Trash2 } from "lucide-react"
import type { Id } from "@gotujto/convex/_generated/dataModel"
import { dealsFormSchema, type DealsFormValues } from "@/lib/schemas/deals"
import {DateTimeController, InputController, NumberInputController} from "@/components/controllers";
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { FieldGroup } from "@/components/ui/field"
import ProductInputController from "@/components/controllers/ProductInputController";
import {addDealsAction, rememberLeafletProductAction} from "@/app/actions";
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
        store: "Lidl",
        dealPrice: undefined,
        regularPrice: undefined,
        promotionDescription: "",
        startsAt: toDateTimeLocalValue(startsAt),
        endsAt: toDateTimeLocalValue(endsAt),
    }
}

export default function DealsForm() {
    const [initialValues] = useState<DealsFormValues>(() => ({deals: [createInitialDeal()]}))
    const [submitError, setSubmitError] = useState<string | null>(null)
    const [submitSuccess, setSubmitSuccess] = useState<string | null>(null)
    const [sourceOffers, setSourceOffers] = useState<(LeafletOffer | null)[]>([null])
    const [savingMatch, setSavingMatch] = useState<string | null>(null)
    const [matchMessages, setMatchMessages] = useState<Record<string, {ok: boolean; message: string} | undefined>>({})
    const [bulkStore, setBulkStore] = useState<DealsFormValues["deals"][number]["store"] | "">("")

    const form = useForm<DealsFormValues>({
        resolver: zodResolver(dealsFormSchema),
        defaultValues: initialValues,
    })

    const { fields, append, remove, replace } = useFieldArray({
        control: form.control,
        name: "deals",
    })

    async function onSubmit(values: DealsFormValues) {
        setSubmitError(null)
        setSubmitSuccess(null)
        try {
            const response = await addDealsAction(values);
            if (!response.success || !("inserted" in response)) {
                setSubmitError(response.error ?? "Nie udalo sie dodac promocji.")
                return
            }
            form.reset({
                deals: [createInitialDeal()],
            })
            setSourceOffers([null])
            setSubmitSuccess(`Dodano promocje: ${response.inserted}. Pominięto identyczne wpisy: ${response.skipped}.`)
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
            const saved = await rememberLeafletProductAction(sourceName, productId)
            setMatchMessages(previous => ({...previous, [rowId]: {ok: true, message: "Zapamiętano: " + sourceName + " → " + saved.productName}}))
        } catch {
            setMatchMessages(previous => ({...previous, [rowId]: {ok: false, message: "Nie udało się zapamiętać dopasowania. Sprawdź, czy produkt istnieje."}}))
        } finally {
            setSavingMatch(null)
        }
    }

    function importOffers(result: LeafletResult, offers: LeafletOffer[]) {
        const imported = offers.map(offer => ({
            productId: (offer.matchedProductId || "") as Id<"products">,
            store: result.store,
            dealPrice: offer.dealPrice ?? undefined,
            regularPrice: offer.regularPrice ?? undefined,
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
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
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
                    <div className="space-y-4">
                        {fields.map((deal, index) => (
                            <Card key={deal.id}>
                                <CardHeader className="flex flex-row items-start justify-between gap-4">
                                    <div className="space-y-1">
                                        <CardTitle className="text-lg">Promocja {index + 1}</CardTitle>
                                        {sourceOffers[index]?.warnings?.map((warning, warningIndex) => <p key={warningIndex} className="text-sm text-orange-400">{warning}</p>)}
                                        <CardDescription>{sourceOffers[index] ? "Oryginalna nazwa z gazetki, str. " + sourceOffers[index]?.page + ": " + (sourceOffers[index]?.originalProductName ?? sourceOffers[index]?.productName) + (sourceOffers[index]?.unit ? " (" + sourceOffers[index]?.unit + ")" : "") : "Wybierz produkt i uzupełnij dane promocji."}</CardDescription>
                                        {sourceOffers[index] && <p className="text-sm"><span className="font-medium">{sourceOffers[index]?.matchSource === "rememberedVariant" ? "Zapamiętany wariant: " : sourceOffers[index]?.matchSource === "remembered" ? "Zapamiętane dopasowanie: " : "Propozycja AI: "}</span>{sourceOffers[index]?.matchedProductName || "brak pewnego dopasowania"}</p>}
                                        {sourceOffers[index]?.matchUnavailable && <p className="text-sm text-orange-400">Propozycja nie jest dostępna w aktualnej bazie — wybierz produkt ręcznie.</p>}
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
                                <CardContent>
                                    <FieldGroup>
                                        <div className="grid gap-4 sm:grid-cols-2">
                                            <ProductInputController name={`deals.${index}.productId`}
                                                                    label="Produkt"
                                                                    initialProductName={sourceOffers[index]?.matchedProductName || sourceOffers[index]?.productName}
                                                                    onProductNameChange={() => setMatchMessages(previous => ({...previous, [deal.id]: undefined}))}
                                            />
                                            <InputController name={`deals.${index}.store` as const}
                                                             label="Sklep"
                                                             placeholder="np. Lidl"
                                            />
                                        </div>
                                        {sourceOffers[index] && <div className="space-y-1">
                                            <Button type="button" variant="outline" disabled={savingMatch !== null} onClick={() => rememberMatch(index, deal.id)}>
                                                {savingMatch === deal.id ? "Zapisywanie..." : "Zapamiętaj to dopasowanie"}
                                            </Button>
                                            <p className="text-xs text-muted-foreground">Zapamiętywana nazwa: {sourceOffers[index]?.productName}</p>
                                            {matchMessages[deal.id] && <p role="status" className={matchMessages[deal.id]?.ok ? "text-sm text-green-500" : "text-sm text-destructive"}>{matchMessages[deal.id]?.message}</p>}
                                        </div>}
                                        <div className="grid gap-4 sm:grid-cols-3">
                                            <NumberInputController name={`deals.${index}.dealPrice` as const}
                                                                   label="Cena promocyjna"
                                            />
                                            <NumberInputController name={`deals.${index}.regularPrice` as const}
                                                                   label="Cena regularna"
                                                                   placeholder="Opcjonalnie"
                                            />
                                            <InputController name={`deals.${index}.promotionDescription` as const}
                                                             label="Opis promocji"
                                                             placeholder="np. 2 + 1 gratis"
                                            />
                                        </div>
                                        <div className="grid gap-4 sm:grid-cols-2">
                                            <DateTimeController name={`deals.${index}.startsAt` as const}
                                                                label="Rozpoczęcie promocji"
                                            />
                                            <DateTimeController name={`deals.${index}.endsAt` as const}
                                                                label="Zakończenie promocji"
                                            />
                                        </div>
                                    </FieldGroup>
                                </CardContent>
                            </Card>
                        ))}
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
