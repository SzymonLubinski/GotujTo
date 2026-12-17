import {internalAction, internalMutation, internalQuery, mutation, query} from "./_generated/server";
import {internal} from "./_generated/api";
import {v} from "convex/values";
import {stores} from "../shared/data/stableData";
import {requireAdmin} from "./lib/requireAdmin";
import {writeAiObservations} from "./leafletFeedback";

const FAILED_ANALYSIS_RETENTION_MS = 24 * 60 * 60 * 1000;
const r2FileValidator = v.object({key: v.string(), readUrl: v.string(), deleteUrl: v.string()});

function validR2File(file: {key: string; readUrl: string; deleteUrl: string}) {
  if (!/^leaflets\/[0-9a-f-]{36}\.pdf$/i.test(file.key)) return false;
  try {
    const read = new URL(file.readUrl), remove = new URL(file.deleteUrl);
    return read.protocol === "https:" && remove.protocol === "https:" &&
      read.hostname === remove.hostname && read.hostname.endsWith(".r2.cloudflarestorage.com") &&
      read.pathname === remove.pathname && read.pathname.endsWith("/" + file.key);
  } catch { return false; }
}

async function queueR2Cleanup(ctx: any, id: any, delayMs = 0) {
  await ctx.scheduler.runAfter(delayMs, (internal as any).leafletAnalyze.deleteR2File, {id, attempt: 0});
}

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

export const prepareR2 = mutation({
  args: {adminSecret: v.string(), fileName: v.string(), store: v.union(...stores.map(s => v.literal(s))), r2File: r2FileValidator, analysisMode: v.optional(v.union(v.literal("free"), v.literal("paid")))},
  handler: async (ctx, {adminSecret, fileName, store, r2File, analysisMode}) => {
    requireAdmin(adminSecret);
    if (fileName.length > 200 || !fileName.toLowerCase().endsWith(".pdf") || !validR2File(r2File)) throw new Error("Nieprawidłowe dane gazetki.");
    const id = await ctx.db.insert("leafletAnalysisJobs", {fileName, store, r2File, analysisMode: analysisMode ?? "free", status: "uploading", createdAt: Date.now()});
    await ctx.scheduler.runAfter(60 * 60 * 1000, (internal as any).leafletGemini.expireR2Upload, {id});
    // Safety net if immediate cleanup cannot be scheduled after a completed job.
    await ctx.scheduler.runAfter(48 * 60 * 60 * 1000, (internal as any).leafletAnalyze.deleteR2File, {id, attempt: 0});
    return id;
  },
});

export const activateR2 = mutation({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return false;
    if (job.status === "queued" || job.status === "processing" || job.status === "complete") return true;
    if (job.status !== "uploading" || !job.r2File) return false;
    await ctx.db.patch(id, {status: "queued"});
    await ctx.scheduler.runAfter(0, (internal as any).leafletAnalyze.analyze, {id, modelIndex: 0});
    return true;
  },
});

export const expireR2Upload = internalMutation({
  args: {id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {id}) => {
    const job = await ctx.db.get(id);
    if (!job || job.status !== "uploading" || !job.r2File) return;
    await ctx.db.patch(id, {status: "failed", error: "Przesyłanie PDF nie zostało zakończone. Wybierz plik ponownie."});
    await queueR2Cleanup(ctx, id);
  },
});

export const get = query({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return null;
    const {analysisStateJson: _analysisStateJson, r2File: _r2File, ...publicJob} = job;
    return publicJob;
  },
});

export const getR2Key = query({
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {adminSecret, id}) => { requireAdmin(adminSecret); return (await ctx.db.get(id))?.r2File?.key ?? null; },
});

export const update = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), status: v.union(v.literal("processing"), v.literal("complete"), v.literal("failed")), resultJson: v.optional(v.string()), error: v.optional(v.string()), progressJson: v.optional(v.string()), analysisStateJson: v.optional(v.string()), expectedState: v.optional(v.union(v.string(), v.null())), aiObservations: v.optional(v.array(v.object({kind: v.union(v.literal("dopasowanie"), v.literal("data"), v.literal("czytelnosc"), v.literal("inne")), detail: v.string(), page: v.optional(v.number())})))},
  handler: async (ctx, {id, expectedState, aiObservations, ...patch}) => {
    const job = await ctx.db.get(id);
    if (!job || !["queued", "processing"].includes(job.status)) return false;
    if (expectedState !== undefined && job.analysisStateJson !== (expectedState ?? undefined)) return false;
    if (patch.status === "complete" && aiObservations?.length) await writeAiObservations(ctx, {jobId: id, store: job.store, observations: aiObservations});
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
    if (job.analysisMode === "paid") return false;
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
    if (job.status !== "uploading" && job.status !== "queued" && job.status !== "processing") return {status: job.status};
    await ctx.db.insert("leafletAnalysisCancellations", {jobId: id});
    await ctx.db.patch(id, {status: "cancelled", analysisStateJson: undefined, resumeExpiresAt: undefined});
    if (job.storageId && await ctx.db.system.get("_storage", job.storageId)) await ctx.storage.delete(job.storageId);
    if (job.r2File) await queueR2Cleanup(ctx, id, job.status === "uploading" ? 12 * 60 * 1000 : 0);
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
  args: {adminSecret: v.string(), id: v.id("leafletAnalysisJobs"), r2File: v.optional(r2FileValidator)},
  handler: async (ctx, {adminSecret, id, r2File}) => {
    requireAdmin(adminSecret);
    const job = await ctx.db.get(id);
    if (!job) return {ok: false as const, reason: "missing" as const};
    // A repeated request after a lost response must not schedule a duplicate job.
    if (job.status === "processing" || job.status === "queued") return {ok: true as const};
    if (job.status !== "failed" || !job.resumeExpiresAt || job.resumeExpiresAt <= Date.now()) {
      return {ok: false as const, reason: "expired" as const};
    }
    if (job.r2File) {
      if (!r2File || r2File.key !== job.r2File.key || !validR2File(r2File)) return {ok: false as const, reason: "file_missing" as const};
    } else if (!job.storageId || !await ctx.db.system.get("_storage", job.storageId)) return {ok: false as const, reason: "file_missing" as const};
    let analysisStateJson = job.analysisStateJson;
    if (analysisStateJson) {
      try { if (!["whole", "batched-v1"].includes(JSON.parse(analysisStateJson)?.mode)) analysisStateJson = undefined; }
      catch { analysisStateJson = undefined; }
    }
    await ctx.db.patch(id, {status: "processing", error: undefined, resumeExpiresAt: undefined, analysisStateJson, ...(r2File ? {r2File} : {})});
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
    if (job.resumeExpiresAt !== undefined && job.storageId && await ctx.db.system.get("_storage", job.storageId)) await ctx.storage.delete(job.storageId);
    await ctx.db.patch(id, {resumeExpiresAt: undefined, analysisStateJson: undefined});
    if (job.r2File) await queueR2Cleanup(ctx, id);
    return {ok: true as const};
  },
});

export const expireRetainedAnalysis = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), resumeExpiresAt: v.number()},
  handler: async (ctx, {id, resumeExpiresAt}) => {
    const job = await ctx.db.get(id);
    // Older cleanup jobs cannot remove a resumed job or its newer checkpoint.
    if (!job || job.status !== "failed" || job.resumeExpiresAt !== resumeExpiresAt || resumeExpiresAt > Date.now()) return;
    if (job.storageId && await ctx.db.system.get("_storage", job.storageId)) await ctx.storage.delete(job.storageId);
    await ctx.db.patch(id, {resumeExpiresAt: undefined, analysisStateJson: undefined});
    if (job.r2File) await queueR2Cleanup(ctx, id);
  },
});

export const requestR2Cleanup = internalMutation({
  args: {id: v.id("leafletAnalysisJobs")},
  handler: async (ctx, {id}) => {
    const job = await ctx.db.get(id);
    if (job?.r2File && (job.status === "complete" || job.status === "cancelled" || (job.status === "failed" && !job.resumeExpiresAt))) await queueR2Cleanup(ctx, id);
  },
});

export const finishR2Cleanup = internalMutation({
  args: {id: v.id("leafletAnalysisJobs"), key: v.string()},
  handler: async (ctx, {id, key}) => {
    const job = await ctx.db.get(id);
    if (job?.r2File?.key === key && (job.status === "complete" || job.status === "cancelled" || (job.status === "failed" && !job.resumeExpiresAt))) await ctx.db.patch(id, {r2File: undefined});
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
