// noinspection JSUnusedGlobalSymbols

import {internalMutation, mutation, query} from "./_generated/server";
import {v} from "convex/values";
import {internal} from "./_generated/api";
import {stores} from "../shared/data/stableData"
import {requireAdmin} from "./lib/requireAdmin";


export const createDeals = mutation({
    args: {
        adminSecret: v.string(),
        deals: v.array(v.object({
            productId: v.id("products"),
            store: v.union(...stores.map((store) => v.literal(store))),
            dealPrice: v.optional(v.number()),
            lowerBy: v.optional(v.number()),
            regularPrice: v.optional(v.number()),
            promotionDescription: v.optional(v.string()),
            startsAt: v.number(),
            endsAt: v.number(),
        }))
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        let inserted = 0;
        let skipped = 0;
        for (const deal of args.deals) {
            if (!await ctx.db.get(deal.productId)) throw new Error("Produkt promocji nie istnieje.");
            if (!Number.isFinite(deal.startsAt) || !Number.isFinite(deal.endsAt) || deal.endsAt <= deal.startsAt) {
                throw new Error("Nieprawidłowy okres promocji.");
            }
            if (deal.dealPrice !== undefined && (!Number.isFinite(deal.dealPrice) || deal.dealPrice <= 0)) {
                throw new Error("Nieprawidłowa cena promocyjna.");
            }
            if (deal.regularPrice !== undefined && (!Number.isFinite(deal.regularPrice) || deal.regularPrice <= 0 || deal.dealPrice === undefined || deal.regularPrice <= deal.dealPrice)) {
                throw new Error("Cena regularna wymaga niższej ceny promocyjnej.");
            }
            const promotionDescription = deal.promotionDescription?.trim() || undefined;
            if (promotionDescription && promotionDescription.length > 280) throw new Error("Opis promocji jest za długi.");
            if (deal.dealPrice === undefined && !promotionDescription) throw new Error("Podaj cenę promocyjną lub opis promocji.");
            const lowerBy = deal.dealPrice !== undefined && deal.regularPrice !== undefined
                ? deal.regularPrice - deal.dealPrice : undefined;
            const existing = await ctx.db.query("deals")
                .withIndex("by_store_endsAt", q => q.eq("store", deal.store).eq("endsAt", deal.endsAt))
                .collect();
            // Nie zakładamy, że różne oferty tego samego składnika to duplikaty.
            if (existing.some(item => item.productId === deal.productId && item.startsAt === deal.startsAt &&
                item.dealPrice === deal.dealPrice && item.regularPrice === deal.regularPrice &&
                (item.promotionDescription?.trim() || undefined) === promotionDescription)) {
                skipped++;
                continue;
            }
            const dealId = await ctx.db.insert("deals", {...deal, lowerBy, promotionDescription});
            inserted++;
            await ctx.scheduler.runAt(
                deal.endsAt,
                internal.deals.deleteExpired,
                {dealId}
            )
        }
        return {inserted, skipped};
    }
})

export const deleteExpired = internalMutation({
    args: {dealId: v.id("deals")},
    handler: async (ctx, args) => {
        await ctx.db.delete("deals", args.dealId)
    }
})

export const getDealsByStore = query({
    args: {stores: v.array(v.union(...stores.map((store) => v.literal(store))))},
    handler: async (ctx, args) => {
        const now = Date.now();
        const selectedStores = args.stores.length > 0
            ? [...new Set(args.stores)]
            : [...stores]

        return (
            await Promise.all(
                selectedStores.map(store =>
                    ctx.db
                        .query("deals")
                        .withIndex("by_store", q => q.eq("store", store))
                        .collect()
                )
            )
        ).flat().filter(deal => deal.startsAt <= now && deal.endsAt >= now)
    }
})
