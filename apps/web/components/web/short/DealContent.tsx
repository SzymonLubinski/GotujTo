import type {ReactNode} from "react";
import {Store} from "lucide-react";


type DealContentProps = {
    dealIngredientCount: number;
    dealStores?: string[];
    requiredGroups: number;
    children: ReactNode;
};

export default function DealContent({
    dealIngredientCount,
    dealStores,
    requiredGroups,
    children,
}: DealContentProps) {
    const stores = Array.isArray(dealStores) ? [...new Set(dealStores)] : [];

    return (
        <div className="pointer-events-none absolute inset-0 z-30 flex h-full w-full flex-col justify-between text-white">
            <div className="max-w-[calc(100%-4.5rem)] p-6 pt-20">
                <div className="rounded-2xl border border-white/15 bg-black/65 p-3.5 shadow-xl backdrop-blur-sm">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-white/90">
                        <span>
                            W promocji: {dealIngredientCount} z {requiredGroups} składników
                        </span>

                        {stores.length > 0 && (
                            <span className="inline-flex items-center gap-1.5 text-white/80">
                                <span aria-hidden className="text-white/40">•</span>
                                <Store className="size-3.5 text-lime-300" />
                                {stores.join(", ")}
                            </span>
                        )}
                    </div>
                </div>
            </div>

            <div className="bg-linear-to-t from-black via-black/70 to-transparent p-6 pb-[calc(env(safe-area-inset-bottom)+5rem)] pr-24 pt-24">
                {children}
            </div>
        </div>
    );
}
