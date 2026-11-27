import {Pressable} from "react-native";
import {Flag} from "lucide-react-native";
import {useConvexAuth, useMutation} from "convex/react";
import {useRouter} from "expo-router";
import {api} from "@gotujto/convex/_generated/api";
import {useToast} from "@/components/ui/toast";

type Props = {targetType: "user" | "recipe" | "blog"; targetId: string};

export function CommunityReportButton({targetType, targetId}: Props) {
    const {isAuthenticated} = useConvexAuth();
    const report = useMutation(api.userDashboard.reportCommunityContent);
    const router = useRouter();
    const {toast} = useToast();
    async function submit() {
        if (!isAuthenticated) { router.push("/(tabs)/profile" as never); return; }
        try {
            const added = await report({targetType, targetId});
            toast({title: added ? "Zgłoszenie przekazane do weryfikacji." : "To zgłoszenie zostało już wysłane.", variant: "success"});
        } catch {
            toast({title: "Nie udało się wysłać zgłoszenia. Spróbuj później.", variant: "destructive"});
        }
    }
    return <Pressable accessibilityRole="button" accessibilityLabel={targetType === "user" ? "Zgłoś użytkownika" : "Zgłoś treść"} hitSlop={10} onPress={() => void submit()} className="h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/30 active:opacity-60"><Flag size={18} color="#fff" /></Pressable>;
}
