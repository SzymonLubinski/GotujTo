type OfferForAttention = {
    matchedProductId?: string | null
    matchedGroupId?: string | null
    groupRestricted?: boolean
    category?: string
    matchUnavailable?: boolean
    matchConflict?: boolean
    matchSource?: string | null
    groupVerified?: boolean
    startsAt?: string | null
    endsAt?: string | null
    promotionDescription?: string | null
}

function isValidDate(value: string | null | undefined): value is string {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const date = new Date(`${value}T00:00:00Z`)
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Use the same requirements as the form that receives the imported offers. */
export function getLeafletOfferAttention(offer: OfferForAttention): string[] {
    const issues: string[] = []
    if (offer.category === "niepewne") issues.push("Niepewna kategoria produktu")
    if ((!offer.matchedProductId?.trim() && !offer.matchedGroupId?.trim()) || offer.matchUnavailable || offer.groupRestricted) issues.push("Brak dostępnego dopasowania produktu lub grupy")
    else if (offer.matchedGroupId?.trim()) {
        if (!offer.groupVerified) issues.push("Sprawdź zakres promocji grupowej")
    }
    else if (offer.matchSource === "ai" ? offer.matchConflict !== false : !["remembered", "rememberedVariant", "catalog"].includes(offer.matchSource ?? "")) issues.push("Sprawdź propozycję dopasowania AI")
    if (!isValidDate(offer.startsAt)) issues.push("Brak lub nieprawidłowa data rozpoczęcia")
    if (!isValidDate(offer.endsAt)) issues.push("Brak lub nieprawidłowa data zakończenia")
    if (isValidDate(offer.startsAt) && isValidDate(offer.endsAt) && offer.endsAt < offer.startsAt) {
        issues.push("Data zakończenia nie może poprzedzać daty rozpoczęcia")
    }
    if ((offer.promotionDescription?.trim().length ?? 0) > 280) issues.push("Opis promocji jest za długi")
    return issues
}

export function hasAvailableLeafletMatch(offer: OfferForAttention): boolean {
    return getLeafletOfferAttention(offer).length === 0
}

/** Update automatic selection without overriding a checkbox the user changed. */
export function reconcileLeafletSelection<T extends OfferForAttention>(
    before: T[], after: T[], selected: ReadonlySet<number>, manuallyChanged: ReadonlySet<number>,
): Set<number> {
    const next = new Set(selected)
    after.forEach((offer, index) => {
        if (manuallyChanged.has(index) || !before[index]) return
        const wasMatched = hasAvailableLeafletMatch(before[index])
        const isMatched = hasAvailableLeafletMatch(offer)
        if (!wasMatched && isMatched) next.add(index)
        else if (wasMatched && !isMatched) next.delete(index)
    })
    return next
}
