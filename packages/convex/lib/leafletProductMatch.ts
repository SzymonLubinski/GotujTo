export function normalizeLeafletProductName(name: string) {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("pl-PL");
}

// Ignore separator commas, while retaining decimal commas such as "1,5".
export function normalizeLeafletNameVariant(name: string) {
  const normalized = normalizeLeafletProductName(name);
  return normalized.replace(/,/g, (_comma, index: number) => {
    const isDecimal = /\d/.test(normalized[index - 1] ?? "") && /\d/.test(normalized[index + 1] ?? "");
    return isDecimal ? "," : " ";
  }).replace(/\s+/g, " ").trim();
}

// Match only unambiguous catalog names; model output never supplies database IDs.
export function indexCatalogNames(products: readonly {_id: string; name: string}[]) {
  const index = new Map<string, string | null>();
  for (const product of products) {
    const name = normalizeLeafletProductName(product.name);
    index.set(name, index.has(name) ? null : product._id);
  }
  return index;
}

export function catalogProductIdForName(name: unknown, index: ReadonlyMap<string, string | null>) {
  return typeof name === "string" ? index.get(normalizeLeafletProductName(name)) ?? null : null;
}

// Only use a unique whole-name match; retain varieties, brands and qualifiers.
export function catalogProductIdForOffer(name: unknown, index: ReadonlyMap<string, string | null>) {
  if (typeof name !== "string") return null;
  const original = normalizeLeafletNameVariant(name);
  if (index.has(original)) return index.get(original) ?? null;
  const withoutBone = original.replace(/\s+bez\s+kości$/u, "").trim();
  const directlyMatched = index.get(withoutBone);
  if (directlyMatched) return directlyMatched;
  if (index.has(withoutBone)) return null;
  const words = withoutBone.split(" ");
  if (!withoutBone || words.some(word => !/^[\p{L}]+$/u.test(word))) return null;
  let match: string | null = null;
  for (const [candidate, id] of index) {
    const candidateWords = candidate.split(" ");
    if (candidateWords.length !== words.length) continue;
    let changed = false;
    const same = candidateWords.every((word, i) => {
      if (word === words[i]) return true;
      if (word.length < 4) return false;
      const forms = word.endsWith("a")
        ? ["y", "i", "e"].map(ending => word.slice(0, -1) + ending)
        : /[^aeiouyąęó]$/u.test(word)
          ? ["y", "i", "e"].map(ending => word + ending)
          : word.endsWith("owy") ? [word.slice(0, -1) + "e"] : [];
      if (!forms.includes(words[i])) return false;
      changed = true;
      return true;
    });
    if (!same || !changed) continue;
    if (!id || match && match !== id) return null;
    match = id;
  }
  return match;
}

export function findRememberedAliasMatches(
  names: string[],
  rules: {normalizedName: string; productId: string}[],
) {
  const exact = new Map<string, Set<string>>();
  const variants = new Map<string, Set<string>>();
  function add(map: Map<string, Set<string>>, key: string, id: string) {
    const ids = map.get(key) ?? new Set<string>();
    ids.add(id);
    map.set(key, ids);
  }
  for (const rule of rules) {
    add(exact, normalizeLeafletProductName(rule.normalizedName), rule.productId);
    add(variants, normalizeLeafletNameVariant(rule.normalizedName), rule.productId);
  }
  return names.flatMap<{normalizedName: string; productId: string; matchType: "exact" | "variant"}>(name => {
    const normalizedName = normalizeLeafletProductName(name);
    const exactIds = exact.get(normalizedName);
    if (exactIds) {
      if (exactIds.size !== 1) return [];
      return [{normalizedName, productId: [...exactIds][0], matchType: "exact" as const}];
    }
    const variantIds = variants.get(normalizeLeafletNameVariant(normalizedName));
    if (!variantIds || variantIds.size !== 1) return [];
    return [{normalizedName, productId: [...variantIds][0], matchType: "variant" as const}];
  });
}

export function filterIgnoredLeafletOffers<T extends {productName?: unknown}>(offers: T[], ignoredNames: ReadonlySet<string>) {
  const keptIndices: number[] = [];
  const ignoredVariants = new Set([...ignoredNames].map(normalizeLeafletNameVariant));
  offers.forEach((offer, index) => {
    if (typeof offer.productName !== "string" || !ignoredVariants.has(normalizeLeafletNameVariant(offer.productName))) keptIndices.push(index);
  });
  return {offers: keptIndices.map(index => offers[index]), keptIndices};
}

export function remapSelectedLeafletOffers(selected: ReadonlySet<number>, keptIndices: number[]) {
  const remapped = new Set<number>();
  keptIndices.forEach((oldIndex, newIndex) => { if (selected.has(oldIndex)) remapped.add(newIndex); });
  return remapped;
}

export function refreshLeafletOfferMatches<T extends {
  productName: string;
  matchSource?: string | null;
  matchedProductId?: string | null;
  matchedProductName?: string | null;
  matchUnavailable?: boolean;
  aiMatchedProductId?: string | null;
  aiMatchedProductName?: string | null;
  aiMatchUnavailable?: boolean;
  aiMatchSource?: "ai" | "catalog" | null;
  groupName?: string;
  groupRestricted?: boolean;
}>(offers: T[], rules: {normalizedName: string; productId: string; productName: string | null}[]): T[] {
  const matches = findRememberedAliasMatches(offers.map(offer => offer.productName), rules);
  const byName = new Map(matches.map(match => [match.normalizedName, match]));
  const namesById = new Map(rules.filter(rule => rule.productName !== null).map(rule => [rule.productId, rule.productName]));
  return offers.map(offer => {
    if (offer.groupName || offer.groupRestricted) return offer;
    const saved = byName.get(normalizeLeafletProductName(offer.productName));
    const name = saved ? namesById.get(saved.productId) : null;
    if (saved && name) return {
      ...offer, matchedProductId: saved.productId, matchedProductName: name,
      matchUnavailable: false, matchSource: saved.matchType === "variant" ? "rememberedVariant" : "remembered",
    } as T;
    if (offer.aiMatchedProductName !== undefined) return {
      ...offer, matchedProductId: offer.aiMatchedProductId ?? null,
      matchedProductName: offer.aiMatchedProductName ?? null,
      matchUnavailable: offer.aiMatchUnavailable ?? false,
      matchSource: offer.aiMatchedProductName ? offer.aiMatchSource ?? "ai" : null,
    } as T;
    if (offer.matchSource === "remembered" || offer.matchSource === "rememberedVariant") return {
      ...offer, matchedProductId: null, matchedProductName: null,
      matchUnavailable: false, matchSource: null,
    } as T;
    return offer;
  });
}

export function resolveRememberedProduct(
  sourceName: unknown,
  remembered: ReadonlyMap<string, {productId: string; productName: string}>,
) {
  if (typeof sourceName !== "string") return null;
  const match = remembered.get(normalizeLeafletProductName(sourceName));
  return match ? {matchedProductId: match.productId, matchedProductName: match.productName, matchUnavailable: false} : null;
}

export function resolveLeafletProduct(
  proposedId: unknown,
  catalog: ReadonlyMap<string, string>,
  currentProducts: ReadonlyMap<string, string>,
) {
  if (typeof proposedId !== "string") {
    return {matchedProductId: null, matchedProductName: null, matchUnavailable: false};
  }
  const name = catalog.get(proposedId);
  if (!name) return {matchedProductId: null, matchedProductName: null, matchUnavailable: false};
  if (currentProducts.get(proposedId) !== name) {
    return {matchedProductId: null, matchedProductName: name, matchUnavailable: true};
  }
  return {matchedProductId: proposedId, matchedProductName: name, matchUnavailable: false};
}
