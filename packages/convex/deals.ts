// noinspection JSUnusedGlobalSymbols

import {internalMutation, mutation, query} from "./_generated/server";
import {v} from "convex/values";
import {internal} from "./_generated/api";
import {stores} from "../shared/data/stableData"
import {requireAdmin} from "./lib/requireAdmin";
import {expandPromotionRelations} from "./lib/expandPromotionRelations";
import {expandGroupDeals} from "./lib/expandGroupDeals";
import {normalizeLeafletNameVariant} from "./lib/leafletProductMatch";


export const createDeals = mutation({
    args: {
        adminSecret: v.string(),
        deals: v.array(v.object({
            productId: v.optional(v.id("products")),
            groupId: v.optional(v.id("promotionGroups")),
            store: v.union(...stores.map((store) => v.literal(store))),
            dealPrice: v.optional(v.number()),
            lowerBy: v.optional(v.number()),
            regularPrice: v.optional(v.number()),
            promotionDescription: v.optional(v.string()),
            sourceProductName: v.optional(v.string()),
            startsAt: v.number(),
            endsAt: v.number(),
        }))
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        let inserted = 0;
        let skipped = 0;
        const insertedIndices: number[] = [];
        for (const [index, deal] of args.deals.entries()) {
            if (!!deal.productId === !!deal.groupId) throw new Error("Wybierz produkt albo grupę produktów.");
            if (deal.productId && !await ctx.db.get(deal.productId)) throw new Error("Produkt promocji nie istnieje.");
            if (deal.groupId) {
                const group = await ctx.db.get(deal.groupId);
                if (!group || !group.productIds.length) throw new Error("Grupa produktów nie istnieje lub jest pusta.");
            }
            if (!Number.isFinite(deal.startsAt) || !Number.isFinite(deal.endsAt) || deal.endsAt <= deal.startsAt) {
                throw new Error("Nieprawidłowy okres promocji.");
            }
            const promotionDescription = deal.promotionDescription?.trim() || undefined;
            if (promotionDescription && promotionDescription.length > 280) throw new Error("Opis promocji jest za długi.");
            const sourceProductName = deal.sourceProductName?.trim() || undefined;
            if (sourceProductName && sourceProductName.length > 300) throw new Error("Nazwa źródłowa jest za długa.");
            const sourceKey = sourceProductName ? normalizeLeafletNameVariant(sourceProductName) : null;
            if (deal.groupId) {
                const groupId = deal.groupId;
                const existing = await ctx.db.query("promotionGroupDeals")
                    .withIndex("by_store_endsAt", q => q.eq("store", deal.store).eq("endsAt", deal.endsAt)).collect();
                if (existing.some(item => item.groupId === groupId && item.store === deal.store && item.startsAt === deal.startsAt && item.endsAt === deal.endsAt &&
                    (sourceKey && item.sourceProductName
                        ? normalizeLeafletNameVariant(item.sourceProductName) === sourceKey
                        : (item.promotionDescription?.trim() || undefined) === promotionDescription))) {
                    skipped++;
                    continue;
                }
                const groupDealId = await ctx.db.insert("promotionGroupDeals", {
                    groupId, store: deal.store, startsAt: deal.startsAt, endsAt: deal.endsAt, promotionDescription, ...(sourceProductName ? {sourceProductName} : {}),
                });
                await ctx.scheduler.runAt(deal.endsAt, (internal as any).deals.deleteExpiredGroup, {groupDealId});
                inserted++;
                insertedIndices.push(index);
                continue;
            }
            if (!deal.productId) throw new Error("Wybierz produkt promocji.");
            const existing = await ctx.db.query("deals")
                .withIndex("by_store_endsAt", q => q.eq("store", deal.store).eq("endsAt", deal.endsAt))
                .collect();
            // Nazwy źródłowe odróżniają marki, nawet gdy należą do jednego składnika.
            if (existing.some(item => item.store === deal.store && item.startsAt === deal.startsAt && item.endsAt === deal.endsAt &&
                (sourceKey && item.sourceProductName
                    ? normalizeLeafletNameVariant(item.sourceProductName) === sourceKey
                    : item.productId === deal.productId && (item.promotionDescription?.trim() || undefined) === promotionDescription))) {
                skipped++;
                continue;
            }
            const dealId = await ctx.db.insert("deals", {
                productId: deal.productId, store: deal.store,
                startsAt: deal.startsAt, endsAt: deal.endsAt, promotionDescription, ...(sourceProductName ? {sourceProductName} : {}),
            });
            inserted++;
            insertedIndices.push(index);
            await ctx.scheduler.runAt(
                deal.endsAt,
                internal.deals.deleteExpired,
                {dealId}
            )
        }
        return {inserted, skipped, insertedIndices};
    }
})

export const deleteExpired = internalMutation({
    args: {dealId: v.id("deals")},
    handler: async (ctx, args) => {
        await ctx.db.delete("deals", args.dealId)
    }
})

export const deleteExpiredGroup = internalMutation({
    args: {groupDealId: v.id("promotionGroupDeals")},
    handler: async (ctx, {groupDealId}) => {
        await ctx.db.delete(groupDealId);
    },
});

export const getDealsByStore = query({
    args: {stores: v.array(v.union(...stores.map((store) => v.literal(store))))},
    handler: async (ctx, args) => {
        const now = Date.now();
        const selectedStores = args.stores.length > 0
            ? [...new Set(args.stores)]
            : [...stores]

        const activeDeals = (
            await Promise.all(
                selectedStores.map(store =>
                    ctx.db
                        .query("deals")
                        .withIndex("by_store", q => q.eq("store", store))
                        .collect()
                )
            )
        ).flat().filter(deal => deal.startsAt <= now && deal.endsAt >= now)
        const groupDeals = (await Promise.all(selectedStores.map(store => ctx.db.query("promotionGroupDeals")
            .withIndex("by_store_endsAt", q => q.eq("store", store).gte("endsAt", now)).collect()))).flat()
            .filter(deal => deal.startsAt <= now);
        const expandedGroups = await expandGroupDeals(ctx, groupDeals);
        return [
            ...await expandPromotionRelations(ctx, activeDeals),
            ...await expandPromotionRelations(ctx, expandedGroups),
        ];
    }
})
