import {useMemo, useState} from "react";
import {ActivityIndicator, Pressable, ScrollView, View} from "react-native";
import {useLocalSearchParams, useRouter} from "expo-router";
import {useQuery} from "convex/react";
import {Clock, Tag, UserRound, Users} from "lucide-react-native";
import {api} from "@gotujto/convex/_generated/api";
import {type Id} from "@gotujto/convex/_generated/dataModel";
import {countDealIngredients} from "@gotujto/convex/lib/dealIngredientCounts";
import {useSelectedStores} from "@/providers/SelectedStoresContext";
import {Text} from "@/components/ui/text";
import RecipeHeader from "@/components/Recipe/RecipeHeader";
import RecipeIngredients from "@/components/Recipe/RecipeIngredients";
import RecipeSteps from "@/components/Recipe/RecipeSteps";
import UnitSystemToggle, {type UnitSystem} from "@/components/Recipe/UnitSystemToggle";
import CommentsSection from "@/components/Comments/CommentsSection";
import ContentDetailActions from "@/components/Content/ContentDetailActions";


export default function RecipeDetailsScreen() {
    const router = useRouter();
    const blockedUsers = useQuery(api.userDashboard.getBlockedUsers, {});
    const {recipeId: recipeIdParam, productId} = useLocalSearchParams<{
        recipeId?: string | string[];
        productId?: string | string[];
    }>();
    const {selectedStores} = useSelectedStores();
    const [unitSystem, setUnitSystem] = useState<UnitSystem>("metric");

    const recipeIdValue = Array.isArray(recipeIdParam)
        ? recipeIdParam[0]
        : recipeIdParam;
    const recipeId = recipeIdValue as Id<"recipes"> | undefined;

    const productIds = useMemo(() => {
        const values = Array.isArray(productId)
            ? productId.flatMap(value => value.split(","))
            : productId
                ? productId.split(",")
                : [];

        return [...new Set(
            values
                .map(value => value.trim())
                .filter(value => value.length > 0),
        )] as Id<"products">[];
    }, [productId]);


    const deals = useQuery(
        api.deals.getDealsByStore,
        selectedStores.length > 0 ? {stores: selectedStores} : "skip",
    );

    const dealStoresByProductId = useMemo(() => {
        const storesByProductId = new Map<string, string[]>();

        for (const deal of deals ?? []) {
            const currentStores = storesByProductId.get(deal.productId) ?? [];
            if (!currentStores.includes(deal.store)) currentStores.push(deal.store);
            storesByProductId.set(deal.productId, currentStores);
        }

        return storesByProductId;
    }, [deals]);
    const dealConditionsByProductId = useMemo(() => {
        const conditions = new Map<string, string[]>();
        for (const deal of deals ?? []) {
            if (!deal.promotionDescription) continue;
            const text = `${deal.store}: ${deal.promotionDescription}`;
            const current = conditions.get(deal.productId) ?? [];
            if (!current.includes(text)) current.push(text);
            conditions.set(deal.productId, current);
        }
        return conditions;
    }, [deals]);

    const dealProductIds = useMemo(() => {
        return [...dealStoresByProductId.keys()] as Id<"products">[];
    }, [dealStoresByProductId]);

    const result = useQuery(
        api.recipes.getRecipeById,
        recipeId
            ? {
                recipeId,
                dealProductIds,
                fridgeProductIds: productIds,
            }
            : "skip",
    );

    if (!recipeId || result === undefined) {
        return (
            <View className="flex-1 items-center justify-center bg-black">
                <ActivityIndicator size="large" color="#f97316" />
                <Text className="mt-4 text-sm text-white/55">
                    Ładowanie przepisu...
                </Text>
            </View>
        );
    }

    if (result === null) {
        return (
            <View className="flex-1 items-center justify-center bg-black px-6">
                <Text className="text-center text-xl font-bold text-white">
                    Nie znaleziono przepisu.
                </Text>
            </View>
        );
    }

    if (result.recipe.authorUserId && (blockedUsers ?? []).includes(result.recipe.authorUserId)) {
        return <View className="flex-1 items-center justify-center bg-black px-6"><Text className="text-center text-white/70">Treść zablokowanego użytkownika jest ukryta. Aby ją zobaczyć, odblokuj autora na jego profilu.</Text><Pressable onPress={() => router.push(`/u/${result.recipe.authorUserId}` as never)} className="mt-4 rounded-full bg-lime-400 px-5 py-3"><Text className="font-semibold text-black">Przejdź do profilu autora</Text></Pressable></View>;
    }

    const {recipe, ingredientGroups, steps} = result;
    const ownedIngredients = ingredientGroups.filter(group => group.ingredients[0].inFridge).length;

    const promotionIngredients = ingredientGroups.flatMap(group => group.ingredients);
    const promotionNames = new Map(promotionIngredients.map(ingredient => [ingredient.productId, ingredient.productName]));
    const promotionCounts = countDealIngredients(promotionIngredients, new Set(dealProductIds), promotionNames);
    const promotedIngredients = promotionCounts.matchedGroups;

    const matchPercentage = ingredientGroups.length > 0
        ? Math.round((ownedIngredients / ingredientGroups.length) * 100)
        : 0;

    return (
        <ScrollView className="flex-1 bg-black"
                    contentContainerStyle={{paddingBottom: 48}}
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="always"
        >
            <RecipeHeader recipe={recipe} />

            <View className="px-5 py-6">
                <View className="flex-row items-start justify-between gap-3">
                    <Text className="flex-1 text-2xl font-bold leading-8 text-white">
                        {recipe.name}
                    </Text>
                    <ContentDetailActions target="recipe" contentId={recipe._id} title={recipe.name} />
                </View>

                <View className="mt-4 flex-row flex-wrap gap-4">
                    <View className="flex-row items-center gap-2">
                        <Clock size={19} color="rgba(255, 255, 255, 0.75)" />
                        <Text className="text-sm text-white/75">
                            {recipe.cookingMinutes} min
                        </Text>
                    </View>

                    <View className="flex-row items-center gap-2">
                        <Users size={19} color="rgba(255, 255, 255, 0.75)" />
                        <Text className="text-sm text-white/75">
                            {recipe.servings} porcji
                        </Text>
                    </View>

                    <Pressable
                        accessibilityRole={recipe.authorUserId ? "link" : undefined}
                        disabled={!recipe.authorUserId}
                        onPress={() => recipe.authorUserId && router.push(`/u/${recipe.authorUserId}` as never)}
                        className="flex-row items-center gap-2 disabled:opacity-100"
                    >
                        <UserRound size={19} color="rgba(255, 255, 255, 0.75)" />
                        <Text className={recipe.authorUserId ? "text-sm text-lime-300" : "text-sm text-white/75"}>
                            {recipe.authorName ?? recipe.authorId}
                        </Text>
                    </Pressable>

                    {promotedIngredients > 0 && (
                        <View className="flex-row items-center gap-2">
                            <Tag size={18} color="#fb923c" />
                            <Text className="text-sm font-medium text-orange-400">
                                W promocji: {promotedIngredients} z {promotionCounts.requiredGroups} składników
                            </Text>
                        </View>
                    )}
                </View>

                {recipe.description ? (
                    <Text className="mt-6 text-base leading-7 text-white/75">
                        {recipe.description}
                    </Text>
                ) : null}

                {ownedIngredients > 0 && (
                    <View className="mt-6 rounded-2xl border border-emerald-400/20 bg-emerald-500/10 p-4">
                        <View className="flex-row items-center justify-between">
                            <Text className="text-sm text-emerald-100/80">
                                Masz {ownedIngredients} z {ingredientGroups.length} składników
                            </Text>

                            <Text className="font-bold text-emerald-400">
                                {matchPercentage}%
                            </Text>
                        </View>

                        <View className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
                            <View className="h-full rounded-full bg-emerald-400"
                                  style={{width: `${matchPercentage}%`}}
                            />
                        </View>
                    </View>
                )}

                <View className="mt-10 flex-row items-end justify-between gap-4">
                    <View className="flex-1">
                        <Text className="text-sm text-white/50">
                            {ingredientGroups.length} składników
                        </Text>
                        <Text className="mt-1 text-2xl font-bold text-white">
                            Składniki
                        </Text>
                    </View>

                    <UnitSystemToggle value={unitSystem}
                                      onValueChange={setUnitSystem}
                    />
                </View>

                <View className="mt-5">
                    <RecipeIngredients ingredientGroups={ingredientGroups}
                                       dealStoresByProductId={dealStoresByProductId}
                                       dealConditionsByProductId={dealConditionsByProductId}
                                       unitSystem={unitSystem}
                    />
                </View>

                <View className="mt-12">
                    <RecipeSteps steps={steps} />
                </View>

                <CommentsSection target="recipe" contentId={recipe._id} />
            </View>
        </ScrollView>
    );
}
