type Ingredient<T extends string> = {productId: T; substitutionGroup: number; groupLevel: number};

/** Exclude water, ordinary salt and pepper; chilli and Sichuan pepper remain distinct. */
export function isBasicSeasoning(name: string | undefined): boolean {
  if (!name) return false;
  const normalized = name.toLocaleLowerCase("pl-PL").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");
  if (normalized.trim() === "woda") return true;
  if (/\b(cayenne|syczuansk\w*)\b/u.test(normalized)) return false;
  return /(?:^|[^a-z0-9])(?:sol|pieprz|pieprzu)(?:$|[^a-z0-9])/u.test(normalized);
}

export function countDealIngredients<T extends string, I extends Ingredient<T>>(
  ingredients: I[], promotedIds: ReadonlySet<T>, names: ReadonlyMap<T, string>,
) {
  const groups = new Map<number, I[]>();
  for (const ingredient of ingredients) {
    const group = groups.get(ingredient.substitutionGroup) ?? [];
    group.push(ingredient);
    groups.set(ingredient.substitutionGroup, group);
  }
  const eligibleIngredients: I[] = [];
  const matchedIds = new Set<T>();
  let requiredGroups = 0;
  let matchedGroups = 0;
  for (const group of groups.values()) {
    const main = group.reduce((first, item) => item.groupLevel < first.groupLevel ? item : first);
    if (isBasicSeasoning(names.get(main.productId))) continue;
    requiredGroups++;
    const eligible = group.filter(item => !isBasicSeasoning(names.get(item.productId)));
    eligibleIngredients.push(...eligible);
    const matched = eligible.filter(item => promotedIds.has(item.productId));
    if (matched.length) {
      matchedGroups++;
      matched.forEach(item => matchedIds.add(item.productId));
    }
  }
  return {eligibleIngredients, matchedIds, requiredGroups, matchedGroups};
}
