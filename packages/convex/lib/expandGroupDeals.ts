import type {Doc} from "../_generated/dataModel";
import type {QueryCtx} from "../_generated/server";

/** Expand group offers in memory; each offer is stored just once. */
export async function expandGroupDeals(ctx: QueryCtx, deals: Doc<"promotionGroupDeals">[]) {
    const groupIds = [...new Set(deals.map(deal => deal.groupId))];
    const groups = await Promise.all(groupIds.map(id => ctx.db.get(id)));
    const byId = new Map(groups.flatMap(group => group ? [[group._id, group] as const] : []));
    return deals.flatMap(deal =>
        [...new Set(byId.get(deal.groupId)?.productIds ?? [])].map(productId => ({...deal, productId})),
    );
}
