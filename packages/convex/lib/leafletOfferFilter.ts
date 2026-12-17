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
  /\b(?:napoj\p{L}*|napój\p{L}*|wod\p{L}*)\s+gazowan\p{L}*/u,
  /\b(?:odplamiacz\p{L}*|wybielacz\p{L}*|płyn\p{L}* do płukania|plyn\p{L}* do plukania|kapsułk\p{L}* do prania|kapsulk\p{L}* do prania|tablet\p{L}* do zmywark\p{L}*)\b/u,
  /\b(?:kawa|kawy|kawę|kawe|herbata|herbaty|herbatę|herbate)\b/u,
  /\b(?:szampon\p{L}*|mydł\p{L}*|mydl\p{L}*|dezodorant\p{L}*|detergent\p{L}*|proszek do prania|płyn do mycia|plyn do mycia|żel pod prysznic|zel pod prysznic|krem do twarzy)\b/u,
  /\bzup\p{L}*\s+chińsk\p{L}*/u,
  /\b(?:pizza|lasagne|lazania)\b/u,
];

// JS word boundaries are ASCII-only, so use Unicode-aware boundaries for Polish names.
function isExcludedName(name: string) {
  const isRawDough = /(?:^|[^\p{L}\p{N}])ciasto\s+(?:na|do)\s+(?:pierog\p{L}*|krokiet\p{L}*)(?:$|[^\p{L}\p{N}])/u.test(name);
  if (!isRawDough && /(?:^|[^\p{L}\p{N}])(?:pierog\p{L}*|krokiet\p{L}*)(?:$|[^\p{L}\p{N}])/u.test(name)) return true;
  return excludedNames.some(pattern => {
    const body = pattern.source.replace(/\\b/g, "");
    const unicodePattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, pattern.flags);
    return unicodePattern.test(name);
  });
}

export function filterLeafletOffers<T extends Offer>(offers: T[]) {
  const seen = new Set<string>();
  const result: T[] = [];
  const counts = {excluded: 0, duplicates: 0};
  for (const offer of offers) {
    const name = typeof offer.productName === "string" ? normalizeLeafletNameVariant(offer.productName) : "";
    if (isExcludedLeafletCategory(offer.category) || name && isExcludedName(name)) { counts.excluded++; continue; }
    if (name) {
      const normalize = (value: unknown) => typeof value === "string" ? normalizeLeafletNameVariant(value) : "";
      const key = JSON.stringify([name, normalize(offer.groupName), normalize(offer.promotionDescription), normalize(offer.unit), offer.startsAt ?? null, offer.endsAt ?? null]);
      if (seen.has(key)) { counts.duplicates++; continue; }
      seen.add(key);
    }
    result.push(offer);
  }
  return {offers: result, counts};
}
