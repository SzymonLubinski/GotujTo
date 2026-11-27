import {useEffect} from "react";
import * as Notifications from "expo-notifications";
import {useRouter} from "expo-router";
import {useConvexAuth, useMutation, useQuery} from "convex/react";
import {api} from "@gotujto/convex/_generated/api";
import {clearSavedPushDevice, getExpoPushTokenIfGranted, savePushDevice} from "@/lib/pushNotifications";
import {runPushDeviceOperation} from "@/lib/pushDeviceSync";

function getPath(response: Notifications.NotificationResponse) {
    const path = response.notification.request.content.data?.path;
    return typeof path === "string" && path.startsWith("/") && !path.startsWith("//") ? path : null;
}

export function PushNotificationHandler() {
    const router = useRouter();
    const {isAuthenticated} = useConvexAuth();
    const preferences = useQuery(api.notifications.getPreferences, isAuthenticated ? {} : "skip");
    const registerDevice = useMutation(api.notifications.registerPushToken);
    const detachDevice = useMutation(api.notifications.detachPushDevice);

    useEffect(() => {
        if (!isAuthenticated || preferences === undefined) return;
        let active = true;
        const pushEnabled = preferences?.pushEnabled ?? false;
        void runPushDeviceOperation(async () => {
            try {
                const registration = await getExpoPushTokenIfGranted();
                if (!active || !registration) return;
                if (pushEnabled) {
                    await savePushDevice(registration.token);
                    if (active) await registerDevice(registration);
                } else {
                    await detachDevice({token: registration.token});
                    if (active) await clearSavedPushDevice();
                }
            } catch {
                // Brak sieci albo usług powiadomień nie powinien blokować startu aplikacji.
            }
        });
        return () => { active = false; };
    }, [isAuthenticated, preferences === undefined, preferences?.pushEnabled, registerDevice, detachDevice]);

    useEffect(() => {
        const openNotification = (response: Notifications.NotificationResponse) => {
            const path = getPath(response);
            if (path) router.push(path as never);
        };
        const subscription = Notifications.addNotificationResponseReceivedListener(openNotification);

        void Notifications.getLastNotificationResponseAsync().then(response => {
            if (response) openNotification(response);
        });

        return () => subscription.remove();
    }, [router]);

    return null;
}
