type Offer = {
  startsAt?: string | null;
  endsAt?: string | null;
  hasOwnDate?: boolean;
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
    const useLeafletEnd = !offer.endsAt && validDate(offer.startsAt) && validDate(endsAt) && offer.startsAt <= endsAt;
    return {
      ...offer,
      startsAt: useLeafletDates ? startsAt : offer.startsAt,
      endsAt: useLeafletDates || useLeafletEnd ? endsAt : offer.endsAt,
      warnings: [...(Array.isArray(offer.warnings) ? offer.warnings : []),
        ...(useLeafletDates ? ["Daty przejęto z pierwszej strony gazetki – sprawdź ich poprawność."] : []),
        ...(useLeafletEnd ? ["Datę końca przejęto z pierwszej strony gazetki – sprawdź jej poprawność."] : [])],
    };
  });
}
