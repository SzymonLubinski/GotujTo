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

/** Verify only a complete, explicitly named group list without extra restrictions. */
export function isUnrestrictedGroupOffer(name: unknown, selectedGroup: string, knownGroups: readonly string[]) {
  if (typeof name !== "string") return false;
  let remainder = normalizeLeafletNameVariant(name);
  let selectedFound = false;
  for (const group of [...knownGroups].sort((a, b) => b.length - a.length)) {
    const normalized = normalizeLeafletProductName(group);
    if (!normalized) continue;
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "gu");
    if (!pattern.test(remainder)) continue;
    if (normalized === normalizeLeafletProductName(selectedGroup)) selectedFound = true;
    remainder = remainder.replace(pattern, " ");
  }
  return selectedFound && /^wszystkie(?:\s+(?:i|oraz))*\s*$/u.test(remainder.replace(/\s+/g, " ").trim());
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

// Only infer a general fish ingredient when the offer explicitly names an unprocessed fillet.
function catalogFishFilletId(name: string, index: ReadonlyMap<string, string | null>) {
  if (!/(?:^|[^\p{L}\p{N}])filet\p{L}*(?=$|[^\p{L}\p{N}])/u.test(name) ||
      /(?:^|[^\p{L}\p{N}])(?:wędzon\p{L}*|wedzon\p{L}*|panierowan\p{L}*|marynowan\p{L}*|przyprawion\p{L}*|smażon\p{L}*|smazon\p{L}*|gotow\p{L}*|w\s+(?:sosie|marynacie|panierce|przyprawach))(?=$|[^\p{L}\p{N}])/u.test(name)) return null;
  const species = [
    {pattern: /(?:^|[^\p{L}\p{N}])halibut\p{L}*(?=$|[^\p{L}\p{N}])/u, name: "halibut", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])dorsz\p{L}*(?=$|[^\p{L}\p{N}])/u, name: "dorsz", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])mintaj\p{L}*(?=$|[^\p{L}\p{N}])/u, name: "mintaj", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])morszczuk\p{L}*(?=$|[^\p{L}\p{N}])/u, name: "morszczuk", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])mirun\p{L}*(?=$|[^\p{L}\p{N}])/u, name: "miruna", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])(?:sola|soli|solę)(?=$|[^\p{L}\p{N}])/u, name: "sola", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])tilapi\p{L}*(?=$|[^\p{L}\p{N}])/u, name: "tilapia", white: true},
    {pattern: /(?:^|[^\p{L}\p{N}])(?:łosoś|łosos\p{L}*|losos\p{L}*)(?=$|[^\p{L}\p{N}])/u, name: "łosoś", white: false},
    {pattern: /(?:^|[^\p{L}\p{N}])(?:pstrąg\p{L}*|pstrag\p{L}*)(?=$|[^\p{L}\p{N}])/u, name: "pstrąg", white: false},
  ].filter(fish => fish.pattern.test(name));
  if (species.length !== 1) return null;
  const fish = species[0];
  if (index.has(fish.name)) return index.get(fish.name) ?? null;
  if (fish.white && index.has("filety z białej ryby")) return index.get("filety z białej ryby") ?? null;
  return index.get("filet rybny") ?? null;
}

// Only use a unique whole-name match; retain varieties, brands and qualifiers.
export function catalogProductIdForOffer(name: unknown, index: ReadonlyMap<string, string | null>) {
  if (typeof name !== "string") return null;
  const original = normalizeLeafletNameVariant(name);
  if (index.has(original)) return index.get(original) ?? null;
  // This is the same cut, provided the offer contains no added processing or other qualifiers.
  if (/^filet(?:y|ów)? z piersi (?:z )?kurczaka$/u.test(original)) {
    return index.get("pierś z kurczaka") ?? null;
  }
  const withoutBone = original.replace(/\s+bez\s+kości$/u, "").trim();
  const directlyMatched = index.get(withoutBone);
  if (directlyMatched) return directlyMatched;
  if (index.has(withoutBone)) return null;
  const words = withoutBone.split(" ");
  if (!withoutBone || words.some(word => !/^[\p{L}]+$/u.test(word))) return catalogFishFilletId(original, index);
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
  return match ?? catalogFishFilletId(original, index);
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
  matchConflict?: boolean;
  aiMatchedProductId?: string | null;
  aiMatchedProductName?: string | null;
  aiMatchUnavailable?: boolean;
  aiMatchSource?: "ai" | "catalog" | null;
  aiMatchConflict?: boolean;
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
      matchUnavailable: false, matchConflict: false, matchSource: saved.matchType === "variant" ? "rememberedVariant" : "remembered",
    } as T;
    if (offer.aiMatchedProductName !== undefined) return {
      ...offer, matchedProductId: offer.aiMatchedProductId ?? null,
      matchedProductName: offer.aiMatchedProductName ?? null,
      matchUnavailable: offer.aiMatchUnavailable ?? false,
      matchConflict: offer.aiMatchConflict,
      matchSource: offer.aiMatchedProductName ? offer.aiMatchSource ?? "ai" : null,
    } as T;
    if (offer.matchSource === "remembered" || offer.matchSource === "rememberedVariant") return {
      ...offer, matchedProductId: null, matchedProductName: null,
      matchUnavailable: false, matchConflict: undefined, matchSource: null,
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
