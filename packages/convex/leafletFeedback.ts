import {mutation, query} from "./_generated/server";
import type {MutationCtx} from "./_generated/server";
import type {Id} from "./_generated/dataModel";
import {v} from "convex/values";
import {requireAdmin} from "./lib/requireAdmin";

const aiKinds = ["dopasowanie", "data", "czytelnosc", "inne"] as const;
const userKinds = ["korekta_produktu", "korekta_daty", "ignorowanie"] as const;
type AiKind = typeof aiKinds[number];
type AiObservation = {kind: AiKind; detail: string; page?: number};
const userKind = v.union(...userKinds.map(kind => v.literal(kind)));

/** Called in the same mutation that completes a job. Never feeds text back to Gemini. */
export async function writeAiObservations(ctx: MutationCtx, args: {jobId: Id<"leafletAnalysisJobs">; store?: string; observations: AiObservation[]}) {
  if (!args.observations.length) return;
  const existing = await ctx.db.query("leafletFeedback").withIndex("by_job", q => q.eq("jobId", args.jobId)).first();
  if (existing) return;
  const createdAt = Date.now();
  for (const observation of args.observations.slice(0, 500)) {
    const detail = observation.detail?.trim();
    if (!aiKinds.includes(observation.kind) || !detail || detail.length > 300 ||
        (observation.page !== undefined && (!Number.isInteger(observation.page) || observation.page < 1))) continue;
    await ctx.db.insert("leafletFeedback", {
      source: "ai", kind: observation.kind, detail, jobId: args.jobId, createdAt,
      ...(args.store && args.store.length <= 100 ? {store: args.store} : {}),
      ...(observation.page !== undefined ? {page: observation.page} : {}),
    });
  }
}

export const recordCorrections = mutation({
  args: {
    adminSecret: v.string(),
    eventId: v.optional(v.string()),
    corrections: v.array(v.object({kind: userKind, detail: v.string(), sourceName: v.optional(v.string()), store: v.optional(v.string())})),
  },
  handler: async (ctx, {adminSecret, corrections, eventId}) => {
    requireAdmin(adminSecret);
    if (corrections.length > 2000 || (eventId !== undefined && (!eventId.trim() || eventId.length > 100))) throw new Error("Nieprawidłowe dane uwag.");
    if (eventId && await ctx.db.query("leafletFeedback").withIndex("by_eventId", q => q.eq("eventId", eventId)).first()) return {saved: 0, duplicate: true};
    for (const item of corrections) {
      if (!item.detail.trim() || item.detail.trim().length > 300 || (item.sourceName?.trim().length ?? 0) > 300 || (item.store?.trim().length ?? 0) > 100) throw new Error("Nieprawidłowe dane uwag.");
    }
    const createdAt = Date.now();
    for (const item of corrections) await ctx.db.insert("leafletFeedback", {
      source: "user", kind: item.kind, detail: item.detail.trim(), createdAt,
      ...(item.sourceName?.trim() ? {sourceName: item.sourceName.trim()} : {}),
      ...(item.store?.trim() ? {store: item.store.trim()} : {}),
      ...(eventId ? {eventId} : {}),
    });
    return {saved: corrections.length, duplicate: false};
  },
});

export const summary = query({
  args: {adminSecret: v.string()},
  handler: async (ctx, {adminSecret}) => {
    requireAdmin(adminSecret);
    const rows = await ctx.db.query("leafletFeedback").withIndex("by_createdAt").order("desc").take(1000);
    type Group = {kind: string; label: string; count: number; latestDetail: string; sourceName?: string; store?: string; lastSeenAt: number};
    const groups = {ai: new Map<string, Group>(), user: new Map<string, Group>()};
    for (const row of rows) {
      const label = row.sourceName || row.detail;
      const key = JSON.stringify([row.kind, label.normalize("NFKC").trim().toLocaleLowerCase("pl-PL"), row.store ?? ""]);
      const group = groups[row.source].get(key);
      if (group) group.count++;
      else groups[row.source].set(key, {kind: row.kind, label, count: 1, latestDetail: row.detail, lastSeenAt: row.createdAt,
        ...(row.sourceName ? {sourceName: row.sourceName} : {}), ...(row.store ? {store: row.store} : {})});
    }
    const sorted = (map: Map<string, Group>) => [...map.values()].sort((a, b) => b.count - a.count || b.lastSeenAt - a.lastSeenAt).slice(0, 20);
    const recent = rows.slice(0, 30).map(row => ({source: row.source, kind: row.kind, detail: row.detail, createdAt: row.createdAt,
      ...(row.sourceName ? {sourceName: row.sourceName} : {}), ...(row.store ? {store: row.store} : {}),
      ...(row.page !== undefined ? {page: row.page} : {})}));
    return {ai: sorted(groups.ai), user: sorted(groups.user), recent, scanned: rows.length, limit: 1000};
  },
});
