import {internalQuery, mutation, query} from "./_generated/server";
import {v} from "convex/values";
import {requireAdmin} from "./lib/requireAdmin";
import {normalizeLeafletNameVariant, normalizeLeafletProductName} from "./lib/leafletProductMatch";

export const ignore = mutation({
  args: {adminSecret: v.string(), sourceName: v.string()},
  handler: async (ctx, {adminSecret, sourceName}) => {
    requireAdmin(adminSecret);
    const cleanName = sourceName.trim();
    const normalizedName = normalizeLeafletProductName(cleanName);
    if (!normalizedName || cleanName.length > 300 || normalizedName.length > 300) throw new Error("Nieprawidłowa nazwa produktu.");
    const existing = await ctx.db.query("leafletIgnoredProducts")
      .withIndex("by_normalized_name", q => q.eq("normalizedName", normalizedName)).unique();
    if (existing) await ctx.db.patch(existing._id, {sourceName: cleanName, updatedAt: Date.now()});
    else await ctx.db.insert("leafletIgnoredProducts", {sourceName: cleanName, normalizedName, updatedAt: Date.now()});
    return {sourceName: cleanName, normalizedName};
  },
});

export const restore = mutation({
  args: {adminSecret: v.string(), normalizedName: v.string()},
  handler: async (ctx, {adminSecret, normalizedName}) => {
    requireAdmin(adminSecret);
    const normalized = normalizeLeafletProductName(normalizedName);
    if (!normalized || normalized.length > 300) throw new Error("Nieprawidłowa nazwa produktu.");
    const existing = await ctx.db.query("leafletIgnoredProducts")
      .withIndex("by_normalized_name", q => q.eq("normalizedName", normalized)).unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});

export const list = query({
  args: {adminSecret: v.string()},
  handler: async (ctx, {adminSecret}) => {
    requireAdmin(adminSecret);
    const rows = await ctx.db.query("leafletIgnoredProducts").collect();
    return rows.map(({sourceName, normalizedName}) => ({sourceName, normalizedName}));
  },
});

export const getForNames = internalQuery({
  args: {names: v.array(v.string())},
  handler: async (ctx, {names}) => {
    if (names.length > 2000) throw new Error("Zbyt wiele nazw do sprawdzenia.");
    const rows = await ctx.db.query("leafletIgnoredProducts").collect();
    const ignoredVariants = new Set(rows.map(row => normalizeLeafletNameVariant(row.normalizedName)));
    return names.filter(name => ignoredVariants.has(normalizeLeafletNameVariant(name)));
  },
});
