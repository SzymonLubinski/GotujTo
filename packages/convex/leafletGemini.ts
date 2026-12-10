import {internalAction, internalMutation, internalQuery, mutation, query} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {stores} from "../shared/data/stableData";
import {requireAdmin} from "./lib/requireAdmin";

export const createUploadUrl = mutation({
  args: {adminSecret: v.string()},
  handler: async (ctx, {adminSecret}) => {
    requireAdmin(adminSecret);
    return ctx.storage.generateUploadUrl();
  },
});

export const start = mutation({
  args: {adminSecret: v.string(), storageId: v.id("_storage"), fileName: v.string(), store: v.union(...stores.map(s => v.literal(s)))},
  handler: async (ctx, args) => {
    requireAdmin(args.adminSecret);
    if (args.fileName.length > 200 || !args.fileName.toLowerCase().endsWith(".pdf")) throw new Error("Wybierz plik PDF.");
    const id = await ctx.db.insert("leafletAnalysisJobs", {storageId: args.storageId, fileName: args.fileName, store: args.store, status: "queued", createdAt: Date.now()});
    await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id});
    return id;
  },
});

export const get = query({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return null;
    const {analysisStateJson: _analysisStateJson, ...publicJob} = job;
    return publicJob;
  },
});

export const update = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), status: v.union(v.literal("processing"), v.literal("complete"), v.literal("failed")), resultJson: v.optional(v.string()), error: v.optional(v.string()), progressJson: v.optional(v.string()), analysisStateJson: v.optional(v.string())},
  handler: async (ctx, {id, ...patch}) => { if (await ctx.db.get(id)) await ctx.db.patch(id, patch); },
});

export const getCurrentProducts = internalQuery({
  args: {ids: v.array(v.string())},
  handler: async (ctx, {ids}) => {
    const results = await Promise.all(ids.map(async rawId => {
      const id = ctx.db.normalizeId("products", rawId);
      if (!id) return null;
      const product = await ctx.db.get(id);
      return product ? {id: product._id as string, name: product.name} : null;
    }));
    return results.filter((product): product is {id: string; name: string} => product !== null);
  },
});

export const getInternal = internalQuery({
  args: {id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {id}) => ctx.db.get(id),
});

// Keep already scheduled jobs working after deployment moves analysis to Node.js.
export const analyze = internalAction({
  args: {id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {id}): Promise<void> => {
    await ctx.runAction((internal as any).leafletAnalyze.analyze, {id});
  },
});
