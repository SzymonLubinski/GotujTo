import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import {Platform} from "react-native";

Notifications.setNotificationHandler({
    handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
    }),
});

const PUSH_DEVICE_KEY = "gotujto.push.device";

async function getPushRegistration() {
    const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
    if (!projectId) throw new Error("Brakuje identyfikatora projektu Expo dla powiadomień.");
    const token = (await Notifications.getExpoPushTokenAsync({projectId})).data;
    const platform = Platform.OS === "ios" ? "ios" : "android";
    return {token, platform} as const;
}

export async function getExpoPushTokenIfGranted() {
    if (!Device.isDevice) return null;
    const permission = await Notifications.getPermissionsAsync();
    return permission.granted ? await getPushRegistration() : null;
}

export async function requestExpoPushToken() {
    if (!Device.isDevice) throw new Error("Powiadomienia push działają tylko na fizycznym urządzeniu.");
    if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("default", {name: "GotujTo", importance: Notifications.AndroidImportance.DEFAULT});
    }
    const permissions = await Notifications.getPermissionsAsync();
    const status = permissions.granted ? permissions.status : (await Notifications.requestPermissionsAsync()).status;
    if (status !== "granted") throw new Error("Brak zgody systemowej na powiadomienia.");
    return await getPushRegistration();
}

export async function savePushDevice(token: string) { await SecureStore.setItemAsync(PUSH_DEVICE_KEY, token); }
export async function getSavedPushDevice() { return await SecureStore.getItemAsync(PUSH_DEVICE_KEY); }
export async function clearSavedPushDevice() { await SecureStore.deleteItemAsync(PUSH_DEVICE_KEY); }
