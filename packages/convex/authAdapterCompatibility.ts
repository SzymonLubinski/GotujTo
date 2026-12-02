import type {BetterAuthOptions} from "better-auth";
import type {AdapterFactory} from "better-auth/adapters";

/** Compatibility for Better Auth's verification cleanup with the Convex adapter. */
export function withConvexVerificationCompatibility(factory: AdapterFactory<BetterAuthOptions>): AdapterFactory<BetterAuthOptions> {
    return options => {
        const adapter = factory(options);
        const deleteMany = adapter.deleteMany.bind(adapter);

        adapter.deleteMany = async args => {
            if (args.model !== "verification") return deleteMany(args);

            const excludedId = args.where.find(clause =>
                (clause.field === "id" || clause.field === "_id")
                && clause.operator === "ne"
                && typeof clause.value === "string",
            );
            const identifier = args.where.find(clause =>
                clause.field === "identifier"
                && (!clause.operator || clause.operator === "eq")
                && typeof clause.value === "string",
            );
            const hasCreatedAtBound = args.where.some(clause =>
                clause.field === "createdAt" && clause.operator === "lte",
            );
            const where = args.where.map(clause =>
                (clause.field === "id" || clause.field === "_id")
                && clause.operator === "ne"
                && typeof clause.value === "string"
                    ? {...clause, operator: "not_in" as const, value: [clause.value]}
                    : clause,
            );

            if (!excludedId || !identifier || !hasCreatedAtBound || args.where.some(clause => clause.connector === "OR")) {
                return deleteMany({...args, where});
            }

            // Convex's identifier index cannot apply Better Auth's createdAt bound.
            // Select by identifier, then let each single-id mutation recheck all
            // original conditions, including the timestamp and excluded id.
            const candidates = await adapter.findMany<{id: string}>({
                model: args.model,
                where: [identifier],
                limit: Number.MAX_SAFE_INTEGER,
            });
            let deleted = 0;
            for (const candidate of candidates) {
                if (typeof candidate.id !== "string") throw new Error("Verification record has no id");
                if (candidate.id === excludedId.value) continue;
                deleted += await deleteMany({
                    ...args,
                    where: [...where, {field: "id", operator: "eq", value: candidate.id}],
                });
            }
            return deleted;
        };

        return adapter;
    };
}
