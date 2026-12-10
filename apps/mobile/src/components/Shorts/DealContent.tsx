import {Text, View} from "react-native";
import {Store} from "lucide-react-native";
import {type ShortItemData} from "@gotujto/shared/types/result-type";
import StandardContent from "./StandardContent";

type DealItem = Extract<ShortItemData, {source: "deals"}>;

type DealContentProps = {
    item: DealItem;
    onOpenRecipe: () => void;
    topInset?: number;
};

export default function DealContent({item, onOpenRecipe, topInset}: DealContentProps) {
    const matchedCount = getGroupCount(item.dealIngredientCount ?? item.matchedGroups);
    const requiredCount = getGroupCount(item.requiredGroups);
    const stores = Array.isArray(item.dealStores) ? [...new Set(item.dealStores)] : [];
    const topContent = (
        <View className="max-w-[85%] rounded-2xl border border-white/15 bg-black/70 px-4 py-3">
            <Text className="text-sm font-medium text-white/90">
                W promocji: {matchedCount} z {requiredCount} składników
            </Text>
            {stores.length > 0 && (
                <View className="mt-2 flex-row items-center gap-1.5">
                    <Store size={14} color="#bef264" />
                    <Text className="flex-1 text-xs text-white/75" numberOfLines={2}>
                        {stores.join(", ")}
                    </Text>
                </View>
            )}
        </View>
    )
    return (
        <StandardContent recipe={item.recipe}
                         topContent={topContent}
                         topInset={topInset}
                         onOpenRecipe={onOpenRecipe}
        />
    );
}
function getGroupCount(groups: unknown): number {
    if (Array.isArray(groups)) {
        return groups.length;
    }

    return typeof groups === "number" ? groups : 0;
}
