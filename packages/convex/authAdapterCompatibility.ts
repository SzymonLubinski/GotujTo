import type {BetterAuthOptions} from "better-auth";
import type {AdapterFactory} from "better-auth/adapters";

/** Compatibility for Better Auth's verification cleanup with the Convex adapter. */
export function withConvexVerificationCompatibility(factory: AdapterFactory<BetterAuthOptions>): AdapterFactory<BetterAuthOptions> {
    return options => {
        const adapter = factory(options);
        const deleteMany = adapter.deleteMany.bind(adapter);

        adapter.deleteMany = args => {
            if (args.model !== "verification") return deleteMany(args);

            return deleteMany({
                ...args,
                where: args.where.map(clause =>
                    (clause.field === "id" || clause.field === "_id")
                    && clause.operator === "ne"
                    && typeof clause.value === "string"
                        ? {...clause, operator: "not_in" as const, value: [clause.value]}
                        : clause,
                ),
            });
        };

        return adapter;
    };
}
