import {normalizeLeafletNameVariant} from "./leafletProductMatch";
import {isExcludedLeafletCategory} from "./leafletCategoryMap";

type Offer = {productName?: unknown; category?: unknown; groupName?: unknown; promotionDescription?: unknown; unit?: unknown; startsAt?: unknown; endsAt?: unknown};

// Match only clear product names; ambiguous ready meals are also handled by the model.
const excludedNames = [
  /\b(?:alkohol|wódka|wodka|piwo|piwa|wino|wina|whisky|whiskey|gin|rum|likier|prosecco|szampan|cydr)\b/u,
  /\b(?:jogurt\p{L}*|danio)\b/u,
  /\b(?:chleb\p{L}*|bułk\p{L}*|bulk\p{L}*|bagietk\p{L}*)\b/u,
  /\b(?:pącz(?:ek|ki|ków|kiem|kach)|pacz(?:ek|ki|kow|kiem|kach)|makowiec|sernik\p{L}*|babk\p{L}*|piernik\p{L}*|zawijaniec|baton\p{L}*|wafelk\p{L}*|chips\p{L}*|chrupk\p{L}*)\b/u,
  /\b(?:cola|sprite|fanta|pepsi|mirinda|oranżad\p{L}*|lemoniad\p{L}*)\b/u,
  /\b(?:nektar\p{L}*|napoj\p{L}*\s+owocow\p{L}*|napój\p{L}*\s+owocow\p{L}*)\b/u,
  /\b(?:karma\p{L}*|karmnik\p{L}*|pasza\p{L}*|brelok\p{L}*|krzesł\p{L}*|krzesl\p{L}*|bateri(?:a|e|i|ę|ą|ach|ami))\b/u,
  /\b(?:przysmak\p{L}*|jedzeni\p{L}*)\s+dla\s+(?:ps\p{L}*|kot\p{L}*|zwierząt|zwierzat)\b/u,
  /\b(?:woda|wody|wodę|wodą|wodzie|wodach|wodami|wodom|wód)\b/u,
  /\b(?:napoj\p{L}*|napój\p{L}*|wod\p{L}*)\s+gazowan\p{L}*/u,
  /\b(?:odplamiacz\p{L}*|wybielacz\p{L}*|płyn\p{L}* do płukania|plyn\p{L}* do plukania|kapsułk\p{L}* do prania|kapsulk\p{L}* do prania|tablet\p{L}* do zmywark\p{L}*)\b/u,
  /\b(?:włoszczyzn\p{L}*|wloszczyzn\p{L}*)\b/u,
  /\b(?:porcj\p{L}*\s+rosołow\p{L}*|porcj\p{L}*\s+rosolow\p{L}*)\b/u,
  /\b(?:zestaw\p{L}*|mieszank\p{L}*|warzyw\p{L}*)\s+(?:do|na)\s+(?:ros[oó]ł\p{L}*|rosol\p{L}*|zup\p{L}*|bigos\p{L}*)\b/u,
  /\b(?:kawa|kawy|kawę|kawe|herbata|herbaty|herbatę|herbate)\b/u,
  /\b(?:szampon\p{L}*|mydł\p{L}*|mydl\p{L}*|dezodorant\p{L}*|detergent\p{L}*|proszek do prania|płyn do mycia|plyn do mycia|żel pod prysznic|zel pod prysznic|krem do twarzy)\b/u,
  /\bzup\p{L}*\s+chińsk\p{L}*/u,
  /\b(?:pizza|lasagne|lazania)\b/u,
];

// JS word boundaries are ASCII-only, so use Unicode-aware boundaries for Polish names.
function isExcludedName(name: string) {
  const isDrinkJuice = /(?:^|[^\p{L}\p{N}])sok(?:i|u|iem|ów|ow)?(?=$|[^\p{L}\p{N}])/u.test(name);
  const isCulinaryCitrusJuice = /(?:^|[^\p{L}\p{N}])sok(?:u)?\s+(?:z\s+)?(?:cytryn\p{L}*|limon\p{L}*)(?=$|[^\p{L}\p{N}])/u.test(name);
  if (isDrinkJuice && !isCulinaryCitrusJuice) return true;
  const isMeat = /(?:^|[^\p{L}\p{N}])(?:kurczak\p{L}*|boczek|boczk\p{L}*|szynk\p{L}*|mięso|mieso|mięs\p{L}*|mies\p{L}*|schab\p{L}*|karkówk\p{L}*|karkowk\p{L}*|żeberk\p{L}*|zeberk\p{L}*|udk\p{L}*|skrzydełk\p{L}*|skrzydelk\p{L}*|polędwic\p{L}*|poledwic\p{L}*)(?=$|[^\p{L}\p{N}])/u.test(name);
  const isPrepared = /(?:^|[^\p{L}\p{N}])(?:w\s+marynacie|marynowan\p{L}*|w\s+przyprawach|przyprawion\p{L}*|gotow\p{L}*\s+do\s+pieczenia)(?=$|[^\p{L}\p{N}])/u.test(name);
  if (isMeat && isPrepared) return true;
  const isRawDough = /(?:^|[^\p{L}\p{N}])ciasto\s+(?:na|do)\s+(?:pierog\p{L}*|krokiet\p{L}*)(?:$|[^\p{L}\p{N}])/u.test(name);
  if (!isRawDough && /(?:^|[^\p{L}\p{N}])(?:pierog\p{L}*|krokiet\p{L}*)(?:$|[^\p{L}\p{N}])/u.test(name)) return true;
  return excludedNames.some(pattern => {
    const body = pattern.source.replace(/\\b/g, "");
    const unicodePattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, pattern.flags);
    return unicodePattern.test(name);
  });
}

export function filterLeafletOffers<T extends Offer>(offers: T[]) {
  const seen = new Map<string, number>();
  const descriptionsByKey = new Map<string, string[]>();
  const result: T[] = [];
  const counts = {excluded: 0, duplicates: 0};
  for (const offer of offers) {
    const name = typeof offer.productName === "string" ? normalizeLeafletNameVariant(offer.productName) : "";
    if (isExcludedLeafletCategory(offer.category) || name && isExcludedName(name)) { counts.excluded++; continue; }
    if (name) {
      const normalize = (value: unknown) => typeof value === "string" ? normalizeLeafletNameVariant(value) : "";
      const hasDates = typeof offer.startsAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(offer.startsAt) &&
        typeof offer.endsAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(offer.endsAt);
      const key = JSON.stringify(hasDates
        ? [name, normalize(offer.groupName), offer.startsAt, offer.endsAt]
        : [name, normalize(offer.groupName), normalize(offer.promotionDescription), normalize(offer.unit), offer.startsAt ?? null, offer.endsAt ?? null]);
      const previousIndex = seen.get(key);
      if (previousIndex !== undefined) {
        counts.duplicates++;
        const previous = result[previousIndex];
        const descriptions = descriptionsByKey.get(key) ?? [];
        if (typeof offer.promotionDescription === "string" && offer.promotionDescription.trim() &&
            !descriptions.some(description => normalize(description) === normalize(offer.promotionDescription))) {
          descriptions.push(offer.promotionDescription);
        }
        if (descriptions.length) result[previousIndex] = {...previous, promotionDescription: descriptions.join(" / ")};
        continue;
      }
      seen.set(key, result.length);
      descriptionsByKey.set(key, typeof offer.promotionDescription === "string" && offer.promotionDescription.trim() ? [offer.promotionDescription] : []);
    }
    result.push(offer);
  }
  return {offers: result, counts};
}
