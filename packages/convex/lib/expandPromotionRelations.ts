import type {Id} from "../_generated/dataModel";
import type {QueryCtx} from "../_generated/server";

/** Expand only explicitly configured, one-way matches; persisted deals remain unchanged. */
export async function expandPromotionRelations<T extends {productId: Id<"products">}>(ctx: QueryCtx, deals: T[]) {
  const sourceIds = [...new Set(deals.map(deal => deal.productId))];
  const relations = await Promise.all(sourceIds.map(sourceProductId =>
    ctx.db.query("promotionProductRelations").withIndex("by_source", q => q.eq("sourceProductId", sourceProductId)).collect(),
  ));
  const bySource = new Map<Id<"products">, Set<Id<"products">>>();
  for (const group of relations) for (const relation of group) {
    const targets = bySource.get(relation.sourceProductId) ?? new Set<Id<"products">>();
    if (relation.targetProductId !== relation.sourceProductId) targets.add(relation.targetProductId);
    bySource.set(relation.sourceProductId, targets);
  }
  return deals.flatMap(deal => [deal, ...[...(bySource.get(deal.productId) ?? [])].map(target => ({
    ...deal,
    productId: target,
    // The target denotes a matching ingredient, not a separately priced product.
    dealPrice: undefined,
    regularPrice: undefined,
    lowerBy: undefined,
  }))]);
}
