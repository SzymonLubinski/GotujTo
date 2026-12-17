// noinspection JSUnusedGlobalSymbols

import {
    mutation,
    query,
    MutationCtx,
    type QueryCtx,
} from "./_generated/server";
import {ConvexError, v} from "convex/values";
import {paginationOptsValidator} from "convex/server";
import {filter} from "convex-helpers/server/filter";
import {type Doc, type Id} from "./_generated/dataModel";
import {customaryUnits, dietTypes, mealTypes, metricUnits, occasions, stores} from "../shared/data/stableData";
import {requireAdmin} from "./lib/requireAdmin";
import {internal} from "./_generated/api";
import {countDealIngredients, isBasicSeasoning} from "./lib/dealIngredientCounts";
import {expandPromotionRelations} from "./lib/expandPromotionRelations";
import {expandGroupDeals} from "./lib/expandGroupDeals";

const DEFAULT_DEALS_LIMIT = 30;
const MAX_DEALS_LIMIT = 30;
const DEFAULT_HOME_FEED_LIMIT = 6;
const MAX_HOME_FEED_LIMIT = 6;
const DEFAULT_FRIDGE_LIMIT = 30;
const MAX_FRIDGE_LIMIT = 30;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

const dietSearchAliases: Record<string, readonly (typeof dietTypes)[number][]> = {
    wege: ["vege", "vegan"],
    wegetarianski: ["vege"],
    wegetarianska: ["vege"],
    wegetarianskie: ["vege"],
    wegan: ["vegan"],
    weganska: ["vegan"],
    weganskie: ["vegan"],
};

function normalizeCategorySearchQuery(value: string) {
    return value
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase();
}

const allowedImageTypes = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
]);

function isManagedAdminVideoKey(videoKey: string) {
    return videoKey.startsWith("recipes/") && videoKey.length <= 300;
}

async function enqueueAdminMediaCleanup(ctx: MutationCtx, videoKey: string | undefined) {
    if (!videoKey || !isManagedAdminVideoKey(videoKey)) {
        return;
    }

    const existingEntry = await ctx.db
        .query("mediaCleanupQueue")
        .withIndex("by_videoKey", index => index.eq("videoKey", videoKey))
        .unique();

    if (!existingEntry) {
        await ctx.db.insert("mediaCleanupQueue", {
            videoKey,
            createdAt: Date.now(),
            attempts: 0,
        });
    }
}

async function consumePendingAdminMedia(
    ctx: MutationCtx,
    imageIds: Id<"_storage">[],
    videoKey: string | undefined,
) {
    const pendingImages = await Promise.all([...new Set(imageIds)].map(storageId =>
        ctx.db
            .query("pendingAdminImageUploads")
            .withIndex("by_storageId", index => index.eq("storageId", storageId))
            .unique(),
    ));
    const pendingVideo = videoKey
        ? await ctx.db
            .query("pendingAdminVideoUploads")
            .withIndex("by_videoKey", index => index.eq("videoKey", videoKey))
            .unique()
        : null;

    await Promise.all([
        ...pendingImages.filter((upload): upload is NonNullable<typeof upload> => upload !== null)
            .map(upload => ctx.db.delete(upload._id)),
        ...(pendingVideo ? [ctx.db.delete(pendingVideo._id)] : []),
    ]);
}

const productObjectV = v.object({
    productId: v.id("products"),
    metricQuantity: v.number(),
    metricUnit: v.union(...metricUnits.map(unit => v.literal(unit))),
    customaryUnit: v.union(...customaryUnits.map(unit => v.literal(unit))),
    customaryQuantity: v.number(),
    optional: v.boolean(),
});

const recipeFieldsV = v.object({
    name: v.string(),
    cookingMinutes: v.number(),
    servings: v.number(),
    images: v.array(v.id("_storage")),
    videoKey: v.optional(v.string()),
    diets: v.array(v.union(...dietTypes.map(type => v.literal(type)))),
    types: v.array(v.union(...mealTypes.map(type => v.literal(type)))),
    occasions: v.array(v.union(...occasions.map(occasion => v.literal(occasion)))),
    description: v.optional(v.string()),
});

const ingredientGroupsV = v.array(v.object({
    main: productObjectV,
    substitutes: v.array(productObjectV),
}));

const recipeStepsV = v.array(v.object({
    description: v.string(),
}));

type RecipeCandidate = {
    recipeId: Id<"recipes">;
    matchedProductIds: Set<Id<"products">>;
    matchedGroups: Set<number>;
    requiredGroups: number;
    matchPercentage: number;
};

type RecipeCandidateWithDetails = RecipeCandidate & {
    recipe: Doc<"recipes">;
    ingredients: Doc<"ingredients">[];
};

type RecipeMatch = {
    groupsMap: Map<number, Doc<"ingredients">[]>;
    missingGroups: Doc<"ingredients">[];
    requiredGroups: number;
    matchedGroups: number;
    matchPercentage: number;
};

export const searchRecipesForAdmin = query({
    args: {
        adminSecret: v.string(),
        phrase: v.string(),
        limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);

        const phrase = args.phrase.trim();

        if (phrase.length < 2) {
            return [];
        }

        const limit = Math.min(
            Math.max(
                Math.floor(args.limit ?? 50),
                1,
            ),
            50,
        );

        return await ctx.db
            .query("recipes")
            .withSearchIndex(
                "by_name_prefix",
                query =>
                    query.search("name", phrase),
            )
            .take(limit);
    },
});

export const createRecipe = mutation({
    args: {
        adminSecret: v.string(),
        step1: recipeFieldsV,
        step2: ingredientGroupsV,
        step3: recipeStepsV,
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        await validateStoredImages(
            ctx,
            args.step1.images,
        );
        if (args.step1.videoKey && !isManagedAdminVideoKey(args.step1.videoKey)) {
            throw new ConvexError({
                code: "INVALID_VIDEO",
                message: "Nieprawidlowy film przepisu.",
            });
        }
        try {
            await consumePendingAdminMedia(ctx, args.step1.images, args.step1.videoKey);
            const recipeId = await ctx.db.insert("recipes", {
                authorId: "David",
                authorName: "David",
                favorite: 0,
                favoriteCount: 0,
                commentCount: 0,
                requiredIngredientGroups: args.step2.length,
                ...args.step1,
            });

            await ctx.db.patch(recipeId, {
                feedRank: getFeedRank(recipeId),
            });

            const ingredients = args.step2.flatMap((group, groupIndex) => {
                const mainIngredient = {
                    recipeId,
                    ...group.main,
                    substitutionGroup: groupIndex,
                    groupLevel: 0,
                    requiredIngredientGroups: args.step2.length,
                };
                const substitutes = group.substitutes.map((substitute, substituteIndex) => ({
                    recipeId,
                    ...substitute,
                    substitutionGroup: groupIndex,
                    groupLevel: substituteIndex + 1,
                    requiredIngredientGroups: args.step2.length,
                }));

                return [mainIngredient, ...substitutes];
            });

            await Promise.all(
                ingredients.map(ingredient => ctx.db.insert("ingredients", ingredient)),
            );

            await Promise.all(
                args.step3.map((step, index) => ctx.db.insert("steps", {
                    recipeId,
                    description: step.description,
                    stepNum: index + 1,
                })),
            );

            await ctx.scheduler.runAfter(
                0,
                internal.indexNow.submitUrls,
                {
                    urls: [`https://gotujto.com/recipe/${recipeId}`],
                },
            );

            return recipeId;
        } catch (error) {
            console.error(error);
            throw new ConvexError({
                code: "CREATE_RECIPE_FAILED",
                message: "Nie udało się dodać przepisu.",
            });
        }
    },
});

export const updateRecipe = mutation({
    args: {
        recipeId: v.id("recipes"),
        adminSecret: v.string(),
        step1: recipeFieldsV,
        step2: ingredientGroupsV,
        step3: recipeStepsV,
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        await validateStoredImages(
            ctx,
            args.step1.images,
        );
        if (args.step1.videoKey && !isManagedAdminVideoKey(args.step1.videoKey)) {
            throw new ConvexError({
                code: "INVALID_VIDEO",
                message: "Nieprawidlowy film przepisu.",
            });
        }
        const recipe = await ctx.db.get(args.recipeId);

        if (!recipe) {
            throw new ConvexError({code: "RECIPE_NOT_FOUND", message: "Nie znaleziono przepisu."});
        }

        const [ingredients, steps] = await Promise.all([
            ctx.db.query("ingredients").withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId)).collect(),
            ctx.db.query("steps").withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId)).collect(),
        ]);
        const removedImageIds = recipe.images.filter(imageId => !args.step1.images.includes(imageId));
        const replacedVideoKey = recipe.videoKey !== args.step1.videoKey
            ? recipe.videoKey
            : undefined;

        await consumePendingAdminMedia(ctx, args.step1.images, args.step1.videoKey);
        await ctx.db.patch(args.recipeId, {
            ...args.step1,
            requiredIngredientGroups: args.step2.length,
        });
        await Promise.all([
            ...ingredients.map(ingredient => ctx.db.delete(ingredient._id)),
            ...steps.map(step => ctx.db.delete(step._id)),
            ...removedImageIds.map(imageId => ctx.storage.delete(imageId)),
        ]);

        const newIngredients = args.step2.flatMap((group, groupIndex) => [
            {
                recipeId: args.recipeId,
                ...group.main,
                substitutionGroup: groupIndex,
                groupLevel: 0,
                requiredIngredientGroups: args.step2.length,
            },
            ...group.substitutes.map((substitute, substituteIndex) => ({
                recipeId: args.recipeId,
                ...substitute,
                substitutionGroup: groupIndex,
                groupLevel: substituteIndex + 1,
                requiredIngredientGroups: args.step2.length,
            })),
        ]);

        await Promise.all([
            ...newIngredients.map(ingredient => ctx.db.insert("ingredients", ingredient)),
            ...args.step3.map((step, index) => ctx.db.insert("steps", {
                recipeId: args.recipeId,
                stepNum: index + 1,
                description: step.description,
            })),
        ]);

        await ctx.scheduler.runAfter(
            0,
            internal.indexNow.submitUrls,
            {
                urls: [`https://gotujto.com/recipe/${args.recipeId}`],
            },
        );

        return {
            recipeId: args.recipeId,
            replacedVideoKey: replacedVideoKey ?? null,
        };
    },
});

export const generateImageUploadUrl = mutation({
    args: {
        adminSecret: v.string()
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        return await ctx.storage.generateUploadUrl();
    },
});

export const registerPendingAdminImageUpload = mutation({
    args: {
        adminSecret: v.string(),
        storageId: v.id("_storage"),
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        await validateStoredImages(ctx, [args.storageId]);
        const existingUpload = await ctx.db
            .query("pendingAdminImageUploads")
            .withIndex("by_storageId", index => index.eq("storageId", args.storageId))
            .unique();

        if (!existingUpload) {
            await ctx.db.insert("pendingAdminImageUploads", {
                storageId: args.storageId,
                createdAt: Date.now(),
            });
        }
    },
});

export const registerPendingAdminVideoUpload = mutation({
    args: {
        adminSecret: v.string(),
        videoKey: v.string(),
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);

        if (!isManagedAdminVideoKey(args.videoKey)) {
            throw new ConvexError({
                code: "INVALID_VIDEO",
                message: "Nieprawidlowy film przepisu.",
            });
        }

        const existingUpload = await ctx.db
            .query("pendingAdminVideoUploads")
            .withIndex("by_videoKey", index => index.eq("videoKey", args.videoKey))
            .unique();

        if (!existingUpload) {
            await ctx.db.insert("pendingAdminVideoUploads", {
                videoKey: args.videoKey,
                createdAt: Date.now(),
            });
        }
    },
});

export const cleanupStalePendingAdminImageUploads = mutation({
    args: {
        adminSecret: v.string(),
        before: v.number(),
        limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        const limit = Math.min(Math.max(Math.floor(args.limit ?? 50), 1), 100);
        const uploads = await ctx.db
            .query("pendingAdminImageUploads")
            .withIndex("by_createdAt", index => index.lte("createdAt", args.before))
            .take(limit);

        await Promise.all(uploads.flatMap(upload => [
            ctx.storage.delete(upload.storageId),
            ctx.db.delete(upload._id),
        ]));

        return uploads.length;
    },
});

export const moveStalePendingAdminVideoUploadsToCleanup = mutation({
    args: {
        adminSecret: v.string(),
        before: v.number(),
        limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);
        const limit = Math.min(Math.max(Math.floor(args.limit ?? 50), 1), 100);
        const uploads = await ctx.db
            .query("pendingAdminVideoUploads")
            .withIndex("by_createdAt", index => index.lte("createdAt", args.before))
            .take(limit);

        await Promise.all(uploads.flatMap(upload => [
            enqueueAdminMediaCleanup(ctx, upload.videoKey),
            ctx.db.delete(upload._id),
        ]));

        return uploads.length;
    },
});

async function validateStoredImages(
    ctx: MutationCtx,
    imageIds: Id<"_storage">[],
) {
    for (const storageId of imageIds) {
        const metadata = await ctx.db.system.get(
            "_storage",
            storageId,
        );

        if (!metadata) {
            throw new ConvexError(
                "Nie znaleziono przesłanego zdjęcia.",
            );
        }

        if (metadata.size > MAX_IMAGE_SIZE) {
            throw new ConvexError(
                "Zdjęcie może mieć maksymalnie 10 MB.",
            );
        }

        if (
            !metadata.contentType ||
            !allowedImageTypes.has(
                metadata.contentType,
            )
        ) {
            throw new ConvexError(
                "Dozwolone formaty zdjęć: JPG, PNG i WebP.",
            );
        }
    }
}

export const getRecipeForEditing = query({
    args: {
        recipeId: v.id("recipes"),
    },
    handler: async (ctx, args) => {
        const recipe = await ctx.db.get(args.recipeId);

        if (!recipe) {
            return null;
        }

        const [ingredients, steps, imageUrls] = await Promise.all([
            ctx.db.query("ingredients").withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId)).collect(),
            ctx.db.query("steps").withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId)).collect(),
            Promise.all(recipe.images.map(storageId => ctx.storage.getUrl(storageId))),
        ]);

        const productIds = [...new Set(ingredients.map(ingredient => ingredient.productId))];
        const productNames = new Map(
            (await Promise.all(productIds.map(productId => ctx.db.get(productId))))
                .filter((product): product is Doc<"products"> => product !== null)
                .map(product => [product._id, product.name]),
        );
        const groups = groupIngredients(ingredients);

        return {
            step1: {
                name: recipe.name,
                cookingMinutes: recipe.cookingMinutes,
                servings: recipe.servings,
                images: recipe.images.flatMap((storageId, index) => {
                    const previewUrl = imageUrls[index];

                    return previewUrl
                        ? [{id: storageId, storageId, previewUrl}]
                        : [];
                }),
                video: recipe.videoKey
                    ? {
                        id: recipe.videoKey,
                        videoKey: recipe.videoKey,
                        previewUrl: `${process.env.R2_PUBLIC_URL}/${recipe.videoKey}`,
                    }
                    : undefined,
                diets: recipe.diets,
                types: recipe.types,
                occasions: recipe.occasions,
                description: recipe.description ?? "",
            },
            step2: [...groups.entries()]
                .sort(([first], [second]) => first - second)
                .flatMap(([, group]) => {
                    const sorted = [...group].sort((first, second) => first.groupLevel - second.groupLevel);
                    const [main, ...substitutes] = sorted.map(ingredient => ({
                        productId: ingredient.productId,
                        productName: productNames.get(ingredient.productId) ?? "",
                        metricUnit: ingredient.metricUnit,
                        customaryUnit: ingredient.customaryUnit,
                        metricQuantity: ingredient.metricQuantity,
                        customaryQuantity: ingredient.customaryQuantity,
                        optional: ingredient.optional,
                    }));

                    return main ? [{main, substitutes}] : [];
                }),
            step3: [...steps]
                .sort((first, second) => first.stepNum - second.stepNum)
                .map(step => ({description: step.description})),
        };
    },
});

export const searchRecipes = query({
    args: {
        query: v.string(),
    },
    handler: async (ctx, args) => {
        const searchQuery = args.query.trim().toLowerCase();
        const categorySearchQuery = normalizeCategorySearchQuery(searchQuery);

        if (searchQuery.length === 0) {
            return {
                recipesByName: [],
                categories: {
                    recipesByDiets: [],
                    recipesByOccasions: [],
                    recipesByMealTypes: [],
                },
            };
        }

        const matchQuery = <T extends string>(items: readonly T[]) => {
            return items.filter(item => item.toLowerCase().includes(categorySearchQuery));
        };

        const filteredDiets = new Set([
            ...matchQuery(dietTypes),
            ...(dietSearchAliases[categorySearchQuery] ?? []),
        ]);
        const filteredOccasions = new Set(matchQuery(occasions));
        const filteredMealTypes = new Set(matchQuery(mealTypes));
        const hasMatchingCategory =
            filteredDiets.size > 0 ||
            filteredOccasions.size > 0 ||
            filteredMealTypes.size > 0;

        const [recipesByName, recipesByCategory] = await Promise.all([
            ctx.db
                .query("recipes")
                .withSearchIndex("by_name_prefix", searchIndex =>
                    searchIndex.search("name", searchQuery),
                )
                .take(5),
            hasMatchingCategory
                ? filter(
                    ctx.db.query("recipes"),
                    recipe =>
                        recipe.diets.some(item => filteredDiets.has(item)) ||
                        recipe.occasions.some(item => filteredOccasions.has(item)) ||
                        recipe.types.some(item => filteredMealTypes.has(item)),
                ).collect()
                : Promise.resolve([]),
        ]);

        return {
            recipesByName,
            categories: {
                recipesByDiets: recipesByCategory.filter(recipe =>
                    recipe.diets.some(item => filteredDiets.has(item)),
                ),
                recipesByOccasions: recipesByCategory.filter(recipe =>
                    recipe.occasions.some(item => filteredOccasions.has(item)),
                ),
                recipesByMealTypes: recipesByCategory.filter(recipe =>
                    recipe.types.some(item => filteredMealTypes.has(item)),
                ),
            },
        };
    },
});

export const getRecipeById = query({
    args: {
        recipeId: v.id("recipes"),
        dealProductIds: v.array(v.id("products")),
        fridgeProductIds: v.array(v.id("products")),
    },
    handler: async (ctx, args) => {
        const recipe = await ctx.db.get(args.recipeId);

        if (!recipe) {
            return null;
        }

        const [media, steps, allIngredients] =
            await Promise.all([
                getRecipeMedia(ctx, recipe),
                ctx.db
                    .query("steps")
                    .withIndex(
                        "by_recipeId",
                        index =>
                            index.eq(
                                "recipeId",
                                args.recipeId,
                            ),
                    )
                    .collect(),
                ctx.db
                    .query("ingredients")
                    .withIndex(
                        "by_recipeId",
                        index =>
                            index.eq(
                                "recipeId",
                                args.recipeId,
                            ),
                    )
                    .collect(),
            ]);

        const dealProductIds =
            new Set(args.dealProductIds);

        const fridgeProductIds =
            new Set(args.fridgeProductIds);

        const ingredientsByGroup =
            groupIngredients(allIngredients);

        const uniqueProductIds = [
            ...new Set(
                [...ingredientsByGroup.values()]
                    .flatMap(ingredients =>
                        ingredients.map(
                            ingredient =>
                                ingredient.productId,
                        ),
                    ),
            ),
        ];

        const productNamesById = new Map(
            (
                await Promise.all(
                    uniqueProductIds.map(productId =>
                        ctx.db.get(productId),
                    ),
                )
            )
                .filter(
                    (
                        product,
                    ): product is Doc<"products"> =>
                        product !== null,
                )
                .map(product => [
                    product._id,
                    product.name,
                ]),
        );

        const ingredientGroups = Array
            .from(ingredientsByGroup.entries())
            .sort(
                ([firstGroup], [secondGroup]) =>
                    firstGroup - secondGroup,
            )
            .map(([group, ingredients]) => {
                const sortedIngredients = [
                    ...ingredients,
                ].sort((first, second) => {
                    const firstPriority =
                        fridgeProductIds.has(
                            first.productId,
                        )
                            ? 0
                            : dealProductIds.has(
                                first.productId,
                            )
                                ? 1
                                : 2;

                    const secondPriority =
                        fridgeProductIds.has(
                            second.productId,
                        )
                            ? 0
                            : dealProductIds.has(
                                second.productId,
                            )
                                ? 1
                                : 2;

                    if (
                        firstPriority !==
                        secondPriority
                    ) {
                        return (
                            firstPriority -
                            secondPriority
                        );
                    }

                    return (
                        first.groupLevel -
                        second.groupLevel
                    );
                });

                const namedIngredients =
                    sortedIngredients.flatMap(
                        ingredient => {
                            const productName =
                                productNamesById.get(
                                    ingredient.productId,
                                );

                            return productName !==
                            undefined
                                ? [{
                                    ...ingredient,
                                    productName,
                                    inFridge:
                                        fridgeProductIds.has(
                                            ingredient.productId,
                                        ),
                                    inDeal:
                                        dealProductIds.has(
                                            ingredient.productId,
                                        ),
                                }]
                                : [];
                        },
                    );

                return {
                    group,
                    ingredients: namedIngredients,
                };
            });

        return {
            recipe: {
                ...recipe,
                ...media,
            },
            ingredientGroups,
            steps,
        };
    },
});

export const getRecipesByProducts = query({
    args: {
        productIds: v.array(v.id("products")),
        limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        const resultLimit = normalizeLimit(
            args.limit,
            DEFAULT_FRIDGE_LIMIT,
            MAX_FRIDGE_LIMIT,
        );
        const candidates = await getRecipeCandidates(
            ctx,
            args.productIds,
        );
        candidates.sort(compareRecipeCandidates);
        const selectedCandidates = await getCandidateDetails(
            ctx,
            candidates.slice(0, resultLimit),
        );
        const evaluatedCandidates = selectedCandidates.map(candidate => ({
            candidate,
            match: getFunc2(
                candidate.ingredients,
                candidate.matchedProductIds,
            ),
        }));
        const missingProductIds = [
            ...new Set(
                evaluatedCandidates.flatMap(({match}) =>
                    match.missingGroups.map(ingredient => ingredient.productId),
                ),
            ),
        ];
        const missingProducts = await Promise.all(
            missingProductIds.map(productId => ctx.db.get(productId)),
        );
        const missingProductNames = new Map(
            missingProducts
                .filter((product): product is Doc<"products"> => product !== null)
                .map(product => [product._id, product.name]),
        );

        return await Promise.all(
            evaluatedCandidates.map(async ({candidate, match}) => {
                const media = await getRecipeMedia(ctx, candidate.recipe);

                return {
                    recipe: {...candidate.recipe, ...media},
                    requiredGroups: match.requiredGroups,
                    missingGroups: match.missingGroups,
                    source: "fridge" as const,
                    missingProductNames: match.missingGroups.flatMap(ingredient => {
                        const productName = missingProductNames.get(ingredient.productId);
                        return productName ? [productName] : [];
                    }),
                    matchedGroups: match.matchedGroups,
                    matchPercentage: match.matchPercentage,
                    fridgeProductIds: [...candidate.matchedProductIds],
                    dealProductIds: [] as Id<"products">[],
                };
            }),
        );
    },
});

export const getRecipesByDeals = query({
    args: {
        stores: v.array(v.union(...stores.map(store => v.literal(store)))),
        limit: v.optional(v.number()),
        asOf: v.optional(v.number()),
        randomSeed: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const asOf = args.asOf ?? Date.now();
        const resultLimit = normalizeLimit(
            args.limit,
            DEFAULT_DEALS_LIMIT,
            MAX_DEALS_LIMIT,
        );
        const selectedStores = args.stores.length > 0
            ? [...new Set(args.stores)]
            : [...stores];
        const deals = (
            await Promise.all(
                selectedStores.map(store =>
                    ctx.db
                        .query("deals")
                        .withIndex("by_store_endsAt", index =>
                            index
                                .eq("store", store)
                                .gt("endsAt", asOf),
                        )
                        .filter(query =>
                            query.lte(
                                query.field("startsAt"),
                                asOf,
                            ),
                        )
                        .collect(),
                ),
            )
        ).flat();

        const groupDeals = (await Promise.all(selectedStores.map(store => ctx.db.query("promotionGroupDeals")
            .withIndex("by_store_endsAt", index => index.eq("store", store).gt("endsAt", asOf))
            .filter(query => query.lte(query.field("startsAt"), asOf)).collect()))).flat();
        const applicableDeals = [
            ...await expandPromotionRelations(ctx, deals),
            ...await expandPromotionRelations(ctx, await expandGroupDeals(ctx, groupDeals)),
        ];
        const productIds = [...new Set(applicableDeals.map(deal => deal.productId))];
        const products = await Promise.all(productIds.map(id => ctx.db.get(id)));
        const names = new Map(products.flatMap(product => product ? [[product._id, product.name] as const] : []));
        const promotedIds = productIds.filter(id => !isBasicSeasoning(names.get(id)));
        const candidates = await getRecipeCandidates(ctx, promotedIds);
        if (args.randomSeed) {
            candidates.sort((first, second) =>
                getSeededScore(args.randomSeed!, first.recipeId) -
                getSeededScore(args.randomSeed!, second.recipeId),
            );
        } else {
            candidates.sort(compareRecipeCandidates);
        }
        const evaluatedCandidates: {candidate: RecipeCandidateWithDetails; match: RecipeMatch; matchedIds: Set<Id<"products">>; dealStores: Doc<"deals">["store"][]}[] = [];
        for (let offset = 0; offset < candidates.length && evaluatedCandidates.length < resultLimit; offset += resultLimit) {
            const batch = await getCandidateDetails(ctx, candidates.slice(offset, offset + resultLimit));
            const missingIds = [...new Set(batch.flatMap(candidate => candidate.ingredients.map(item => item.productId)))].filter(id => !names.has(id));
            const missingProducts = await Promise.all(missingIds.map(id => ctx.db.get(id)));
            for (const product of missingProducts) if (product) names.set(product._id, product.name);
            for (const candidate of batch) {
                const counts = countDealIngredients(candidate.ingredients, candidate.matchedProductIds, names);
                if (!counts.matchedGroups) continue;
                const match = getFunc2(counts.eligibleIngredients, counts.matchedIds);
                const dealStores = [...new Set(applicableDeals.filter(deal => counts.matchedIds.has(deal.productId)).map(deal => deal.store))];
                evaluatedCandidates.push({candidate, match, matchedIds: counts.matchedIds, dealStores});
                if (evaluatedCandidates.length >= resultLimit) break;
            }
        }

        return await Promise.all(
            evaluatedCandidates
                .map(async ({candidate, match, matchedIds, dealStores}) => {
                    const media = await getRecipeMedia(ctx, candidate.recipe);

                    return {
                        recipe: {...candidate.recipe, ...media},
                        missingGroups: match.missingGroups,
                        requiredGroups: match.requiredGroups,
                        source: "deals" as const,
                        matchedGroups: match.matchedGroups,
                        dealIngredientCount: match.matchedGroups,
                        dealStores,
                        matchPercentage: match.matchPercentage,
                        dealProductIds: [...matchedIds],
                        fridgeProductIds: [] as Id<"products">[],
                    };
                }),
        );
    },
});

export const getRecipesPaginated = query({
    args: {
        paginationOpts: paginationOptsValidator,
        excludedRecipeIds: v.array(v.id("recipes")),
        randomSeed: v.string(),
        createdBefore: v.number(),
    },
    handler: async (ctx, args) => {
        const excludedRecipeIds =
            new Set(args.excludedRecipeIds);

        // Istniejące przepisy nie mają feedRank do czasu zakończenia migracji.
        // Ten wariant zachowuje działający feed lokalnie i po wdrożeniu schematu,
        // a po backfillu cała baza przejdzie na szybki indeks by_feedRank.
        const hasRankedRecipe = await ctx.db
            .query("recipes")
            .withIndex("by_feedRank", index =>
                index.gte("feedRank", 0),
            )
            .first();

        if (!hasRankedRecipe) {
            const orderedRecipes = (await ctx.db
                .query("recipes")
                .collect())
                .filter(recipe =>
                    recipe._creationTime <= args.createdBefore &&
                    !excludedRecipeIds.has(recipe._id),
                )
                .sort((first, second) => {
                    const firstScore = getSeededScore(
                        args.randomSeed,
                        first._id,
                    );
                    const secondScore = getSeededScore(
                        args.randomSeed,
                        second._id,
                    );

                    if (firstScore !== secondScore) {
                        return firstScore - secondScore;
                    }

                    return first._id < second._id ? -1 : 1;
                });

            const parsedOffset = args.paginationOpts.cursor
                ? Number.parseInt(args.paginationOpts.cursor, 10)
                : 0;
            const offset =
                Number.isSafeInteger(parsedOffset) && parsedOffset >= 0
                    ? parsedOffset
                    : 0;
            const legacyPageRecipes = orderedRecipes.slice(
                offset,
                offset + args.paginationOpts.numItems,
            );
            const page = await Promise.all(
                legacyPageRecipes.map(async recipe => ({
                    recipe: {
                        ...recipe,
                        ...await getRecipeMedia(ctx, recipe),
                    },
                    source: "standard" as const,
                    dealProductIds: [] as Id<"products">[],
                    fridgeProductIds: [] as Id<"products">[],
                })),
            );

            return {
                page,
                isDone: offset + legacyPageRecipes.length >= orderedRecipes.length,
                continueCursor: String(offset + legacyPageRecipes.length),
            };
        }

        const feedCursor = parseFeedCursor(args.paginationOpts.cursor);
        const rankAnchor = getSeededScore("feed-anchor", args.randomSeed);
        const isWrapping = feedCursor?.phase === "before";
        const paginationOpts = {
            ...args.paginationOpts,
            cursor: feedCursor?.cursor ?? null,
        };
        const rankedRecipeQuery = isWrapping
            ? ctx.db
                .query("recipes")
                .withIndex("by_feedRank", index =>
                    index
                        .gte("feedRank", 0)
                        .lt("feedRank", rankAnchor),
                )
            : ctx.db
                .query("recipes")
                .withIndex("by_feedRank", index =>
                    index.gte("feedRank", rankAnchor),
                );
        const pageRecipes = await rankedRecipeQuery
            .filter(query =>
                query.and(
                    query.lte(
                        query.field("_creationTime"),
                        args.createdBefore,
                    ),
                    ...[...excludedRecipeIds].map(recipeId =>
                        query.neq(query.field("_id"), recipeId),
                    ),
                ),
            )
            .paginate(paginationOpts);

        const recipes = pageRecipes.page;
        let isDone = pageRecipes.isDone;
        let continueCursor = pageRecipes.continueCursor;

        if (!isWrapping && pageRecipes.isDone) {
            // Convex allows only one `.paginate()` call in a single function.
            // Continue with the lower part of the circular ranking in the next
            // client request instead of trying to fill this page with a second query.
            isDone = false;
            continueCursor = stringifyFeedCursor({
                phase: "before",
                cursor: null,
            });
        } else if (!isWrapping && !pageRecipes.isDone) {
            continueCursor = stringifyFeedCursor({
                phase: "after",
                cursor: pageRecipes.continueCursor,
            });
        } else if (isWrapping && !pageRecipes.isDone) {
            continueCursor = stringifyFeedCursor({
                phase: "before",
                cursor: pageRecipes.continueCursor,
            });
        }

        const page = await Promise.all(
            recipes.map(async recipe => {
                const media =
                    await getRecipeMedia(ctx, recipe);

                return {
                    recipe: {
                        ...recipe,
                        ...media,
                    },
                    source: "standard" as const,
                    dealProductIds:
                        [] as Id<"products">[],
                    fridgeProductIds:
                        [] as Id<"products">[],
                };
            }),
        );

        return {
            page,
            isDone,
            continueCursor,
        };
    },
});

export const getHomeFeedRecipes = query({
    args: {
        limit: v.optional(v.number()),
        randomSeed: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const limit = normalizeLimit(
            args.limit,
            DEFAULT_HOME_FEED_LIMIT,
            MAX_HOME_FEED_LIMIT,
        );
        const recipes = await ctx.db
            .query("recipes")
            .order("desc")
            .collect();
        const selectedRecipes = args.randomSeed
            ? recipes
                .sort((first, second) =>
                    getSeededScore(args.randomSeed!, first._id) -
                    getSeededScore(args.randomSeed!, second._id),
                )
                .slice(0, limit)
            : recipes.slice(0, limit);

        return await Promise.all(
            selectedRecipes.map(async recipe => ({
                recipe: {
                    ...recipe,
                    ...await getRecipeMedia(ctx, recipe),
                },
                source: "standard" as const,
                dealProductIds: [] as Id<"products">[],
                fridgeProductIds: [] as Id<"products">[],
            })),
        );
    },
});

async function getRecipeMedia(ctx: QueryCtx, recipe: Doc<"recipes">) {
    const [imageUrls, publicAuthor] = await Promise.all([
        Promise.all(recipe.images.map(imageId => ctx.storage.getUrl(imageId))),
        recipe.authorUserId
            ? ctx.db
                .query("publicProfiles")
                .withIndex("by_userId", index => index.eq("userId", recipe.authorUserId!))
                .unique()
            : null,
    ]);
    const images = imageUrls.filter((url): url is string => url !== null);
    const videoKey = recipe.videoKey
        ? `${process.env.R2_PUBLIC_URL}/${recipe.videoKey}`
        : undefined;

    return {
        images,
        videoKey,
        ...(publicAuthor ? {authorName: publicAuthor.name} : {}),
        ...(publicAuthor?.image ? {authorAvatarUrl: publicAuthor.image} : {}),
    };
}

async function getRecipeCandidates(
    ctx: QueryCtx,
    productIds: Id<"products">[],
): Promise<RecipeCandidate[]> {
    const uniqueProductIds = [...new Set(productIds)];

    if (uniqueProductIds.length === 0) {
        return [];
    }

    const matchingIngredients = (
        await Promise.all(
            uniqueProductIds.map(productId =>
                ctx.db
                    .query("ingredients")
                    .withIndex("by_productId", index => index.eq("productId", productId))
                    .collect(),
            ),
        )
    ).flat();
    const candidatesByRecipeId = new Map<
        Id<"recipes">,
        {
            matchedProductIds: Set<Id<"products">>;
            matchedGroups: Set<number>;
            requiredGroups: number;
        }
    >();

    for (const ingredient of matchingIngredients) {
        const candidate = candidatesByRecipeId.get(ingredient.recipeId) ?? {
            matchedProductIds: new Set<Id<"products">>(),
            matchedGroups: new Set<number>(),
            requiredGroups: 0,
        };

        candidate.matchedProductIds.add(ingredient.productId);
        candidate.matchedGroups.add(ingredient.substitutionGroup);
        candidate.requiredGroups = Math.max(
            candidate.requiredGroups,
            ingredient.requiredIngredientGroups ?? 0,
        );

        candidatesByRecipeId.set(ingredient.recipeId, candidate);
    }

    return [...candidatesByRecipeId.entries()].flatMap(
        ([recipeId, candidate]) => {
            if (candidate.requiredGroups === 0) {
                return [];
            }

            return [{
                recipeId,
                matchedProductIds: candidate.matchedProductIds,
                matchedGroups: candidate.matchedGroups,
                requiredGroups: candidate.requiredGroups,
                matchPercentage: Math.round(
                    (candidate.matchedGroups.size / candidate.requiredGroups) * 100,
                ),
            }];
        },
    );
}

async function getCandidateDetails(
    ctx: QueryCtx,
    candidates: RecipeCandidate[],
): Promise<RecipeCandidateWithDetails[]> {
    const candidatesWithDetails = await Promise.all(
        candidates.map(async candidate => {
            const [recipe, ingredients] = await Promise.all([
                ctx.db.get(candidate.recipeId),
                ctx.db
                    .query("ingredients")
                    .withIndex("by_recipeId", index =>
                        index.eq("recipeId", candidate.recipeId),
                    )
                    .collect(),
            ]);

            return recipe
                ? {...candidate, recipe, ingredients}
                : null;
        }),
    );

    return candidatesWithDetails.filter(
        (candidate): candidate is RecipeCandidateWithDetails => candidate !== null,
    );
}

function compareRecipeCandidates(
    first: RecipeCandidate,
    second: RecipeCandidate,
) {
    if (second.matchPercentage !== first.matchPercentage) {
        return second.matchPercentage - first.matchPercentage;
    }

    if (second.matchedGroups.size !== first.matchedGroups.size) {
        return second.matchedGroups.size - first.matchedGroups.size;
    }

    return first.recipeId < second.recipeId ? -1 : 1;
}

function getFunc2(ingredients: Doc<"ingredients">[], matchedProductIds: ReadonlySet<Id<"products">>,): RecipeMatch {
    const groupsMap = groupIngredients(ingredients);
    const missingGroups: Doc<"ingredients">[] = [];
    let matchedGroups = 0;

    for (const group of groupsMap.values()) {
        const hasMatch = group.some(ingredient =>
            matchedProductIds.has(ingredient.productId),
        );

        if (hasMatch) {
            matchedGroups += 1;
        } else {
            const defaultIngredient = group.reduce((best, ingredient) => {
                return ingredient.groupLevel < best.groupLevel ? ingredient : best;
            });

            missingGroups.push(defaultIngredient);
        }
    }

    const requiredGroups = groupsMap.size;
    const matchPercentage = requiredGroups === 0
        ? 0
        : Math.round((matchedGroups / requiredGroups) * 100);

    return {
        groupsMap,
        missingGroups,
        requiredGroups,
        matchedGroups,
        matchPercentage,
    };
}

function groupIngredients(ingredients: Doc<"ingredients">[]) {
    const groupsMap = new Map<number, Doc<"ingredients">[]>();

    for (const ingredient of ingredients) {
        const group = groupsMap.get(ingredient.substitutionGroup) ?? [];
        group.push(ingredient);
        groupsMap.set(ingredient.substitutionGroup, group);
    }

    return groupsMap;
}

function normalizeLimit(requestedLimit: number | undefined, defaultLimit: number, maximumLimit: number) {
    if (requestedLimit === undefined || !Number.isFinite(requestedLimit)) {
        return defaultLimit;
    }

    return Math.min(
        Math.max(Math.floor(requestedLimit), 1),
        maximumLimit,
    );
}

export const getRecipesForSitemap = query({
    args: {},
    handler: async ctx => {
        const recipes = await ctx.db
            .query("recipes")
            .collect();

        return recipes.map(recipe => ({
            recipeId: recipe._id,
            createdAt: recipe._creationTime,
        }));
    },
});

export const getRecipeDirectory = query({
    args: {},
    handler: async ctx => {
        const recipes = await ctx.db
            .query("recipes")
            .order("desc")
            .collect();

        return recipes.map(recipe => ({
            recipeId: recipe._id,
            name: recipe.name,
            description: recipe.description,
            cookingMinutes: recipe.cookingMinutes,
        }));
    },
});

function getFeedRank(recipeId: Id<"recipes">) {
    return getSeededScore("feed-rank", recipeId);
}

function getSeededScore(
    seed: string,
    value: string,
) {
    const input = `${seed}:${value}`;
    let hash = 2166136261;

    for (let index = 0; index < input.length; index++) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
}

type FeedCursor = {
    phase: "after" | "before";
    cursor: string | null;
};

function parseFeedCursor(cursor: string | null): FeedCursor | null {
    if (!cursor) {
        return null;
    }

    try {
        const parsed = JSON.parse(cursor) as Partial<FeedCursor>;

        if (
            (parsed.phase !== "after" && parsed.phase !== "before") ||
            (parsed.cursor !== null && typeof parsed.cursor !== "string")
        ) {
            return null;
        }

        return {
            phase: parsed.phase,
            cursor: parsed.cursor,
        };
    } catch {
        return null;
    }
}

function stringifyFeedCursor(cursor: FeedCursor) {
    return JSON.stringify(cursor);
}

export const deleteRecipe = mutation({
    args: {
        recipeId: v.id("recipes"),
        adminSecret: v.string(),
    },
    handler: async (ctx, args) => {
        requireAdmin(args.adminSecret);

        const recipe = await ctx.db.get(args.recipeId);

        if (!recipe) {
            throw new ConvexError({
                code: "RECIPE_NOT_FOUND",
                message: "Nie znaleziono przepisu.",
            });
        }

        const [ingredients, steps, favorites, comments] = await Promise.all([
            ctx.db
                .query("ingredients")
                .withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId))
                .collect(),
            ctx.db
                .query("steps")
                .withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId))
                .collect(),
            ctx.db
                .query("favoriteRecipes")
                .withIndex("by_recipeId", index => index.eq("recipeId", args.recipeId))
                .collect(),
            ctx.db
                .query("comments")
                .withIndex("by_recipe_createdAt", index => index.eq("recipeId", args.recipeId))
                .collect(),
        ]);
        const commentReports = await Promise.all(
            comments.map(comment => ctx.db
                .query("commentReports")
                .withIndex("by_target", index =>
                    index.eq("targetType", "recipe").eq("commentId", comment._id),
                )
                .collect()),
        );

        await Promise.all([
            ...ingredients.map(ingredient => ctx.db.delete(ingredient._id)),
            ...steps.map(step => ctx.db.delete(step._id)),
            ...favorites.map(favorite => ctx.db.delete(favorite._id)),
            ...comments.map(comment => ctx.db.delete(comment._id)),
            ...commentReports.flat().map(report => ctx.db.delete(report._id)),
            ...recipe.images.map(imageId => ctx.storage.delete(imageId)),
        ]);

        await ctx.db.delete(args.recipeId);

        await ctx.scheduler.runAfter(
            0,
            internal.indexNow.submitUrls,
            {
                urls: [`https://gotujto.com/recipe/${args.recipeId}`],
            },
        );
        
        return {
            recipeId: args.recipeId,
            videoKey: recipe.videoKey ?? null,
        };
    },
});
