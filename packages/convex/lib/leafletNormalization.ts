type PriceBasis = "100g" | "kg" | "other" | null;
type Offer = {
  startsAt?: string | null;
  endsAt?: string | null;
  hasOwnDate?: boolean;
  dealPrice?: number | null;
  regularPrice?: number | null;
  dealPriceBasis?: PriceBasis;
  regularPriceBasis?: PriceBasis;
  promotionDescription?: string | null;
  warnings?: string[];
};

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function normalizeLeafletOffers<T extends Offer>(offers: T[], startsAt: unknown, endsAt: unknown): T[] {
  const hasValidRange = validDate(startsAt) && validDate(endsAt) && startsAt <= endsAt;
  return offers.map(offer => {
    const useLeafletDates = hasValidRange && offer.hasOwnDate === false && !offer.startsAt && !offer.endsAt;
    const convertDeal = offer.dealPriceBasis === "100g" && typeof offer.dealPrice === "number" && Number.isFinite(offer.dealPrice);
    const convertRegular = offer.regularPriceBasis === "100g" && typeof offer.regularPrice === "number" && Number.isFinite(offer.regularPrice);
    const note = [convertDeal && "promocyjna", convertRegular && "regularna"].filter(Boolean).join(" i ");
    const differentBasis = (convertDeal && typeof offer.regularPrice === "number" && offer.regularPriceBasis !== "100g" && offer.regularPriceBasis !== "kg") ||
      (convertRegular && typeof offer.dealPrice === "number" && offer.dealPriceBasis !== "100g" && offer.dealPriceBasis !== "kg");
    return {
      ...offer,
      startsAt: useLeafletDates ? startsAt : offer.startsAt,
      endsAt: useLeafletDates ? endsAt : offer.endsAt,
      dealPrice: convertDeal ? Math.round(offer.dealPrice! * 1000) / 100 : offer.dealPrice,
      regularPrice: convertRegular ? Math.round(offer.regularPrice! * 1000) / 100 : offer.regularPrice,
      promotionDescription: note ? [offer.promotionDescription, `Cena ${note} przeliczona ze 100 g na 1 kg.`].filter(Boolean).join(" ") : offer.promotionDescription,
      warnings: [...(Array.isArray(offer.warnings) ? offer.warnings : []), ...(useLeafletDates ? ["Daty przejęto z pierwszej strony gazetki — sprawdź ich poprawność."] : []), ...(differentBasis ? ["Sprawdź jednostki: ceny mogą dotyczyć różnych ilości produktu."] : [])],
    };
  });
}
