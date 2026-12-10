import {internalAction, internalMutation, internalQuery, mutation, query} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {stores} from "../shared/data/stableData";
import {requireAdmin} from "./lib/requireAdmin";

const FAILED_ANALYSIS_RETENTION_MS = 24 * 60 * 60 * 1000;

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
  handler: async (ctx, {id, ...patch}) => {
    const job = await ctx.db.get(id);
    if (!job || !["queued", "processing"].includes(job.status)) return false;
    await ctx.db.patch(id, patch);
    return true;
  },
});

export const getStatus = internalQuery({
  args: {id: v.id("leafletAnalysisJobs")},
  // Avoid repeatedly reading a potentially large checkpoint while Gemini runs.
  handler: async (ctx, {id}) => (await ctx.db.query("leafletAnalysisCancellations").withIndex("by_job", q => q.eq("jobId", id)).first()) ? "cancelled" : "processing",
});

// Checking the status and scheduling must happen in one transaction.
export const scheduleNext = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), modelIndex: v.number()},
  handler: async (ctx, {id, modelIndex}) => {
    if (!Number.isInteger(modelIndex) || modelIndex < 0 || modelIndex > 2) return false;
    const job = await ctx.db.get(id);
    if (!job || job.status !== "processing") return false;
    await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex});
    return true;
  },
});

// Persist the completed batch and schedule its successor atomically.
export const saveBatchAndSchedule = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), expectedState: v.optional(v.string()), analysisStateJson: v.string(), progressJson: v.string()},
  handler: async (ctx, {id, expectedState, analysisStateJson, progressJson}) => {
    const job = await ctx.db.get(id);
    if (!job || job.status !== "processing" || job.analysisStateJson !== expectedState) return false;
    await ctx.db.patch(id, {analysisStateJson, progressJson});
    await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: 0});
    return true;
  },
});

export const cancel = mutation({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return {status: "missing" as const};
    if (job.status !== "queued" && job.status !== "processing") return {status: job.status};
    await ctx.db.insert("leafletAnalysisCancellations", {jobId: id});
    await ctx.db.patch(id, {status: "cancelled", analysisStateJson: undefined, resumeExpiresAt: undefined});
    if (await ctx.db.system.get("_storage", job.storageId)) await ctx.storage.delete(job.storageId);
    return {status: "cancelled" as const};
  },
});

// Store the checkpoint and arrange cleanup in the same transaction that marks the job failed.
export const markFailed = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), error: v.string(), progressJson: v.string(), resumable: v.boolean()},
  handler: async (ctx, {id, error, progressJson, resumable}) => {
    const job = await ctx.db.get(id);
    if (!job || job.status !== "processing") return false;
    const resumeExpiresAt = resumable ? Date.now() + FAILED_ANALYSIS_RETENTION_MS : undefined;
    await ctx.db.patch(id, {status: "failed", error, progressJson, resumeExpiresAt,
      ...(resumable ? {} : {analysisStateJson: undefined})});
    if (resumeExpiresAt !== undefined) {
      await ctx.scheduler.runAt(resumeExpiresAt, (internal as any).leafletGemini.expireRetainedAnalysis, {id, resumeExpiresAt});
    }
    return resumable;
  },
});

export const resume = mutation({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return {ok: false as const, reason: "missing" as const};
    // A repeated request after a lost response must not schedule a duplicate job.
    if (job.status === "processing" || job.status === "queued") return {ok: true as const};
    if (job.status !== "failed" || !job.resumeExpiresAt || job.resumeExpiresAt <= Date.now()) {
      return {ok: false as const, reason: "expired" as const};
    }
    if (!await ctx.db.system.get("_storage", job.storageId)) return {ok: false as const, reason: "file_missing" as const};
    let analysisStateJson = job.analysisStateJson;
    if (analysisStateJson) {
      try { if (!["whole", "batched-v1"].includes(JSON.parse(analysisStateJson)?.mode)) analysisStateJson = undefined; }
      catch { analysisStateJson = undefined; }
    }
    await ctx.db.patch(id, {status: "processing", error: undefined, resumeExpiresAt: undefined, analysisStateJson});
    await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: 0});
    return {ok: true as const};
  },
});

export const discard = mutation({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return {ok: true as const};
    if (job.status !== "failed") return {ok: false as const};
    if (job.resumeExpiresAt !== undefined && await ctx.db.system.get("_storage", job.storageId)) await ctx.storage.delete(job.storageId);
    await ctx.db.patch(id, {resumeExpiresAt: undefined, analysisStateJson: undefined});
    return {ok: true as const};
  },
});

export const expireRetainedAnalysis = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), resumeExpiresAt: v.number()},
  handler: async (ctx, {id, resumeExpiresAt}) => {
    const job = await ctx.db.get(id);
    // Older cleanup jobs cannot remove a resumed job or its newer checkpoint.
    if (!job || job.status !== "failed" || job.resumeExpiresAt !== resumeExpiresAt || resumeExpiresAt > Date.now()) return;
    if (await ctx.db.system.get("_storage", job.storageId)) await ctx.storage.delete(job.storageId);
    await ctx.db.patch(id, {resumeExpiresAt: undefined, analysisStateJson: undefined});
  },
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
