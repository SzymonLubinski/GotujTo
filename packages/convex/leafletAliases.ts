import {internalQuery, mutation, query} from "./_generated/server";
import {v} from "convex/values";
import {requireAdmin} from "./lib/requireAdmin";
import {findRememberedAliasMatches, normalizeLeafletProductName} from "./lib/leafletProductMatch";

export const remember = mutation({
  args: {adminSecret: v.string(), sourceName: v.string(), productId: v.id("products")},
  handler: async (ctx, {adminSecret, sourceName, productId}) => {
    requireAdmin(adminSecret);
    const cleanName = sourceName.trim();
    const normalizedName = normalizeLeafletProductName(cleanName);
    if (!normalizedName || cleanName.length > 300 || normalizedName.length > 300) {
      throw new Error("Nieprawidłowa nazwa produktu z gazetki.");
    }
    const product = await ctx.db.get(productId);
    if (!product) throw new Error("Wybrany produkt nie istnieje.");
    const existing = await ctx.db.query("leafletProductAliases")
      .withIndex("by_normalized_name", q => q.eq("normalizedName", normalizedName)).unique();
    const fields = {normalizedName, sourceName: cleanName, productId, updatedAt: Date.now()};
    if (existing) await ctx.db.patch(existing._id, fields);
    else await ctx.db.insert("leafletProductAliases", fields);
    return {productName: product.name};
  },
});

// Learn explicitly submitted corrections, including those for skipped duplicates; never replace an existing mapping.
export const rememberConfirmed = mutation({
  args: {adminSecret: v.string(), corrections: v.array(v.object({sourceName: v.string(), productId: v.id("products")}))},
  handler: async (ctx, {adminSecret, corrections}) => {
    requireAdmin(adminSecret);
    if (corrections.length > 2000) throw new Error("Zbyt wiele dopasowań.");
    let saved = 0;
    const conflicts: string[] = [];
    const choicesByName = new Map<string, Set<string>>();
    for (const {sourceName, productId} of corrections) {
      const normalizedName = normalizeLeafletProductName(sourceName);
      if (!normalizedName) continue;
      const choices = choicesByName.get(normalizedName) ?? new Set<string>();
      choices.add(productId);
      choicesByName.set(normalizedName, choices);
    }
    for (const {sourceName, productId} of corrections) {
      const cleanName = sourceName.trim();
      const normalizedName = normalizeLeafletProductName(cleanName);
      if (!normalizedName || cleanName.length > 300 || normalizedName.length > 300 || !await ctx.db.get(productId)) continue;
      if ((choicesByName.get(normalizedName)?.size ?? 0) > 1) {
        if (!conflicts.some(name => normalizeLeafletProductName(name) === normalizedName)) conflicts.push(cleanName);
        continue;
      }
      const existing = await ctx.db.query("leafletProductAliases")
        .withIndex("by_normalized_name", q => q.eq("normalizedName", normalizedName)).unique();
      if (existing) {
        if (existing.productId !== productId && !conflicts.includes(cleanName)) conflicts.push(cleanName);
        continue;
      }
      await ctx.db.insert("leafletProductAliases", {normalizedName, sourceName: cleanName, productId, updatedAt: Date.now()});
      saved++;
    }
    return {saved, conflicts};
  },
});

export const list = query({
  args: {adminSecret: v.string()},
  handler: async (ctx, {adminSecret}) => {
    requireAdmin(adminSecret);
    const rows = await ctx.db.query("leafletProductAliases").collect();
    return await Promise.all(rows.map(async row => {
      const product = await ctx.db.get(row.productId);
      return {sourceName: row.sourceName, normalizedName: row.normalizedName, productId: row.productId as string, productName: product?.name ?? null};
    }));
  },
});

export const update = mutation({
  args: {adminSecret: v.string(), originalName: v.string(), sourceName: v.string(), productId: v.id("products")},
  handler: async (ctx, {adminSecret, originalName, sourceName, productId}) => {
    requireAdmin(adminSecret);
    const oldKey = normalizeLeafletProductName(originalName);
    const cleanName = sourceName.trim();
    const newKey = normalizeLeafletProductName(cleanName);
    if (!oldKey || oldKey.length > 300 || !newKey || cleanName.length > 300 || newKey.length > 300) throw new Error("Nieprawidłowa nazwa produktu.");
    const product = await ctx.db.get(productId);
    if (!product) throw new Error("Wybrany produkt nie istnieje.");
    const existing = await ctx.db.query("leafletProductAliases").withIndex("by_normalized_name", q => q.eq("normalizedName", oldKey)).unique();
    if (!existing) return {ok: false as const, reason: "missing" as const};
    if (oldKey !== newKey) {
      const duplicate = await ctx.db.query("leafletProductAliases").withIndex("by_normalized_name", q => q.eq("normalizedName", newKey)).unique();
      if (duplicate) return {ok: false as const, reason: "duplicate" as const};
    }
    await ctx.db.patch(existing._id, {sourceName: cleanName, normalizedName: newKey, productId, updatedAt: Date.now()});
    return {ok: true as const};
  },
});

export const remove = mutation({
  args: {adminSecret: v.string(), normalizedName: v.string()},
  handler: async (ctx, {adminSecret, normalizedName}) => {
    requireAdmin(adminSecret);
    const normalized = normalizeLeafletProductName(normalizedName);
    if (!normalized || normalized.length > 300) throw new Error("Nieprawidłowa nazwa produktu.");
    const existing = await ctx.db.query("leafletProductAliases")
      .withIndex("by_normalized_name", q => q.eq("normalizedName", normalized)).unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});

export const getForNames = internalQuery({
  args: {names: v.array(v.string())},
  handler: async (ctx, {names}) => {
    if (names.length > 2000) throw new Error("Zbyt wiele nazw do sprawdzenia.");
    const rules = await ctx.db.query("leafletProductAliases").collect();
    const matches = findRememberedAliasMatches(names, rules.map(row => ({normalizedName: row.normalizedName, productId: row.productId as string})));
    const ids = [...new Set(matches.map(match => match.productId))];
    const products = await Promise.all(ids.map(async rawId => {
      const id = ctx.db.normalizeId("products", rawId);
      const product = id ? await ctx.db.get(id) : null;
      return product ? {id: product._id as string, name: product.name} : null;
    }));
    const namesById = new Map(products.filter((product): product is {id: string; name: string} => product !== null).map(product => [product.id, product.name]));
    return matches.flatMap(match => {
      const productName = namesById.get(match.productId);
      return productName ? [{...match, productName}] : [];
    });
  },
});
