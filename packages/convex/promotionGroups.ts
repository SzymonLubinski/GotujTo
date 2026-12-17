import {internalMutation, internalQuery, query} from "./_generated/server";
import {v} from "convex/values";
import {requireAdmin} from "./lib/requireAdmin";

export const listForAnalysis = internalQuery({
    args: {},
    handler: async ctx => {
        const groups = await ctx.db.query("promotionGroups").collect();
        return groups.map(group => ({id: group._id, name: group.name, productCount: group.productIds.length}));
    },
});

export const list = query({
    args: {adminSecret: v.string()},
    handler: async (ctx, {adminSecret}) => {
        requireAdmin(adminSecret);
        const groups = await ctx.db.query("promotionGroups").collect();
        return groups.map(group => ({id: group._id, name: group.name, productCount: group.productIds.length}));
    },
});

// Initial groups are resolved against the target deployment, never against exported IDs.
const initialGroups = [
    {name: "kasze", products: ["kasza bulgur", "kasza gryczana", "kasza pęczak"]},
    {name: "ryże", products: ["ryż basmati", "ryż biały", "ryż arabski", "ryż arborio", "ryż brązowy", "ryż do sushi", "ryż jaśminowy"]},
    {name: "makarony", products: [
        "makaron spaghetti pszenny", "makaron spaghetti pełnoziarnisty", "makaron spaghetti orkiszowy",
        "makaron penne rigate", "makaron chow mein", "makaron farfalle", "makaron fettuccine",
        "makaron jajeczny", "makaron kolanka", "makaron ryżowy", "makaron spaghetti",
        "makaron tagliatelle", "makaron udon", "makaron vermicelli", "makaron z brązowego ryżu",
        "makaron penne", "makaron łazanki",
    ]},
] as const;

export const seedInitialGroups = internalMutation({
    args: {},
    handler: async ctx => {
        const existing = await Promise.all(initialGroups.map(group =>
            ctx.db.query("promotionGroups").withIndex("by_name", q => q.eq("name", group.name)).collect(),
        ));
        if (existing.some(matches => matches.length > 1)) return {ok: false as const, error: "Niejednoznaczne nazwy grup."};
        const missingGroups = initialGroups.filter((_, index) => existing[index].length === 0);
        const names = [...new Set(missingGroups.flatMap(group => [...group.products]))];
        const products = await Promise.all(names.map(async name => ({
            name, matches: await ctx.db.query("products").withIndex("by_name", q => q.eq("name", name)).collect(),
        })));
        const invalidProducts = products.filter(product => product.matches.length !== 1)
            .map(product => ({name: product.name, matches: product.matches.length}));
        if (invalidProducts.length) return {ok: false as const, invalidProducts};
        const byName = new Map(products.map(product => [product.name, product.matches[0]._id]));
        for (const group of missingGroups) {
            await ctx.db.insert("promotionGroups", {name: group.name, productIds: group.products.map(name => byName.get(name)!)});
        }
        return {ok: true as const, added: missingGroups.map(group => group.name), existing: initialGroups.length - missingGroups.length};
    },
});
