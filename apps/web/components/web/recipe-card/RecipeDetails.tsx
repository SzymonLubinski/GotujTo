"use client";

import {useEffect, useMemo, useState} from "react";
import Link from "next/link";
import {Clock, Ruler, CakeSlice, ChefHat } from "lucide-react";
import {useQuery} from "convex/react";
import {api} from "@gotujto/convex/_generated/api";
import {stores, type StoresT} from "@gotujto/shared/data/stableData";
import {Card, CardContent} from "@/components/ui/card";
import {Progress} from "@/components/ui/progress";
import {ToggleGroup, ToggleGroupItem} from "@/components/ui/toggle-group";
import RecipeProducts from "@/components/web/recipe-card/RecipeProducts";
import RecipeSteps from "@/components/web/recipe-card/RecipeSteps";
import {RecipeHeader} from "@/components/web/recipe-card/RecipeHeader";
import {RecipeHeaderNavigation} from "@/components/web/recipe-card/RecipeHeaderNavigation";
import {ContactFormSheet} from "@/components/web/contact/ContactFormSheet";
import {FavoriteRecipeButton} from "@/components/web/recipe-card/FavoriteRecipeButton";
import {RecipeCommentsSection} from "@/components/web/recipe-card/RecipeComments";
import {ShareButton} from "@/components/web/ShareButton";
import {Button} from "@/components/ui/button";
import {type RecipeResultsType} from "@gotujto/shared/types/result-type";

type UnitSystem = "metric" | "customary";

type RecipeDetailsProps = {
    result: RecipeResultsType;
};

const STORES_STORAGE_KEY = "gotujto:selected-stores";

function readSelectedStores(): StoresT[] {
    try {
        const saved = sessionStorage.getItem(STORES_STORAGE_KEY);

        if (saved === null) return [...stores];

        const parsed = JSON.parse(saved);
        return Array.isArray(parsed)
            ? parsed.filter((store): store is StoresT => stores.includes(store))
            : [...stores];
    } catch {
        return [...stores];
    }
}

export function RecipeDetails({result}: RecipeDetailsProps) {
    const [unitSystem, setUnitSystem] =
        useState<UnitSystem>("customary");
    const [selectedStores, setSelectedStores] = useState<StoresT[] | null>(null);

    useEffect(() => {
        setSelectedStores(readSelectedStores());
    }, []);

    const deals = useQuery(
        api.deals.getDealsByStore,
        selectedStores && selectedStores.length > 0
            ? {stores: selectedStores}
            : "skip",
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

    if (!result) {
        return <div>Nie znaleziono przepisu.</div>;
    }

    const {
        recipe,
        steps,
        ingredientGroups,
    } = result;

    const fridgeIngredients = ingredientGroups.filter(
        group => group.ingredients[0]?.inFridge === true,
    ).length;

    const hasFridgeProducts =
        fridgeIngredients > 0;

    const matchPercentage =
        ingredientGroups.length > 0
            ? Math.round(
                (
                    fridgeIngredients /
                    ingredientGroups.length
                ) * 100,
            )
            : 0;

    const fallbackImage =
        "https://images.unsplash.com/photo-1761019646782-4bc46ba43fe9?q=80&w=1631&auto=format&fit=crop";

    const images =
        recipe.images?.length
            ? recipe.images
            : [fallbackImage];

    return (
        <article className="mx-auto min-h-screen w-full max-w-3xl bg-background pb-16 lg:max-w-6xl lg:px-8 lg:py-10">
            <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start lg:gap-10">
                <div className="relative min-w-0 lg:sticky lg:top-8">
                    <RecipeHeaderNavigation />

                    <RecipeHeader
                        title={recipe.name}
                        images={images}
                        videoUrl={recipe.videoKey}
                    />
                </div>

                <section className="min-w-0 space-y-6 px-5 py-8 sm:px-8 lg:p-0">
                    <div className="flex items-start justify-between gap-4">
                        <h1 className="text-2xl font-bold tracking-tight">
                            {recipe.name}
                        </h1>

                        <div className="flex shrink-0 items-center gap-2">
                            <FavoriteRecipeButton recipeId={recipe._id} />
                            <ShareButton
                                path={`/recipe/${recipe._id}`}
                                title={recipe.name}
                                text={`Zobacz przepis: ${recipe.name}`}
                            />
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 text-sm text-white/90 sm:text-base">
                        <div className="flex items-center gap-3">
                            <Clock className="size-5" />
                            <span>
                                {recipe.cookingMinutes} min
                            </span>
                        </div>

                        <div className="flex items-center gap-3">
                            <CakeSlice className="size-5" />
                            <span>
                                {recipe.servings} porcji
                            </span>
                        </div>
                        <div className="flex items-center gap-3">
                            {recipe.authorAvatarUrl ? (
                                <img
                                    src={recipe.authorAvatarUrl}
                                    alt=""
                                    aria-hidden
                                    className="size-6 rounded-full object-cover"
                                />
                            ) : <ChefHat className="size-5" />}
                            {recipe.authorUserId ? <Link href={`/u/${recipe.authorUserId}`} className="transition-colors hover:text-lime-300">{recipe.authorName ?? recipe.authorId}</Link> : <span>{recipe.authorName ?? recipe.authorId}</span>}
                        </div>
                    </div>
                    {recipe.description && (
                        <p className="whitespace-pre-line leading-7 text-muted-foreground">
                            {recipe.description}
                        </p>
                    )}
                    <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
                        <div className="space-y-1">
                            {hasFridgeProducts && (
                                <p className="text-sm text-muted-foreground">
                                    Masz {fridgeIngredients} z{" "}
                                    {ingredientGroups.length} składników
                                </p>
                            )}

                            <h3 className="text-xl font-bold tracking-tight">
                                Składniki
                            </h3>
                        </div>

                        <div className="flex flex-col items-start gap-2 sm:items-end">
                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                <Ruler className="size-4" />
                                <span>Jednostki</span>
                            </div>

                            <ToggleGroup
                                type="single"
                                value={unitSystem}
                                onValueChange={value => {
                                    if (value) {
                                        setUnitSystem(
                                            value as UnitSystem,
                                        );
                                    }
                                }}
                                variant="outline"
                                size="sm"
                            >
                                <ToggleGroupItem
                                    value="metric"
                                    aria-label="Pokaż jednostki metryczne"
                                >
                                    Metryczne
                                </ToggleGroupItem>

                                <ToggleGroupItem
                                    value="customary"
                                    aria-label="Pokaż jednostki użytkowe"
                                >
                                    Użytkowe
                                </ToggleGroupItem>
                            </ToggleGroup>
                        </div>
                    </div>

                    {hasFridgeProducts && (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between text-sm">
                                <span className="text-muted-foreground">
                                    Dopasowanie składników
                                </span>

                                <span className="font-semibold">
                                    {matchPercentage}%
                                </span>
                            </div>

                            <Progress
                                value={matchPercentage}
                                aria-label={`Dopasowanie składników ${matchPercentage}%`}
                            />
                        </div>
                    )}

                    <Card className="overflow-hidden py-0">
                        <CardContent className="p-0">
                            <RecipeProducts
                                ingredientGroups={ingredientGroups}
                                dealStoresByProductId={dealStoresByProductId}
                                dealConditionsByProductId={dealConditionsByProductId}
                                unitSystem={unitSystem}
                            />
                        </CardContent>
                    </Card>
                </section>
            </div>

            <div className="px-5 pt-4 sm:px-8 lg:mx-auto lg:mt-12 lg:max-w-3xl lg:px-0 lg:pt-0">
                <RecipeSteps steps={steps} />

                <div className="mt-8 border-t border-border pt-6">
                    <RecipeCommentsSection recipeId={recipe._id} />
                </div>

                <div className="mt-8 border-t border-border pt-6">
                    <ContactFormSheet
                        recipe={{
                            recipeId: recipe._id,
                            recipeName: recipe.name,
                        }}
                    >
                        <Button type="button" variant="outline">
                            Zgłoś błąd w przepisie
                        </Button>
                    </ContactFormSheet>
                </div>
            </div>
        </article>
    );
}
