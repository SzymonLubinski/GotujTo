import {internalMutation} from "./_generated/server";

// Kierunek: produkt w promocji → składnik, który również ma być oznaczony.
const additionalRelations = [
    ["cytryna", "skórka z cytryny"],
    ["cytryna", "sok z cytryny"],
    ["pomarańcza", "skórka pomarańczowa"],
    ["bulion drobiowy", "bulion mięsny"],
    ["bulion wołowy", "bulion mięsny"],
    ["bulion jagnięcy", "bulion mięsny"],
    ["musztarda dijon", "musztarda"],
    ["filety z białej ryby", "filet rybny"],
] as const;

export const importAdditionalRelations = internalMutation({
    args: {},
    handler: async ctx => {
        const names = [...new Set(additionalRelations.flatMap(pair => [...pair]))];
        const products = await Promise.all(names.map(async name => ({
            name,
            matches: await ctx.db.query("products").withIndex("by_name", q => q.eq("name", name)).collect(),
        })));
        const invalidProducts = products
            .filter(product => product.matches.length !== 1)
            .map(product => ({name: product.name, matches: product.matches.length}));
        if (invalidProducts.length) return {ok: false as const, invalidProducts};

        const byName = new Map(products.map(product => [product.name, product.matches[0]._id]));
        let added = 0;
        let existing = 0;
        for (const [source, target] of additionalRelations) {
            const sourceProductId = byName.get(source)!;
            const targetProductId = byName.get(target)!;
            const previous = await ctx.db.query("promotionProductRelations")
                .withIndex("by_source_target", q => q.eq("sourceProductId", sourceProductId).eq("targetProductId", targetProductId))
                .first();
            if (previous) {
                existing++;
                continue;
            }
            await ctx.db.insert("promotionProductRelations", {sourceProductId, targetProductId});
            added++;
        }
        return {ok: true as const, added, existing};
    },
});
