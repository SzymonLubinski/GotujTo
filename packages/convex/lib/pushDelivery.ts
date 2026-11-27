const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const BATCH_SIZE = 100;

type PushNotification = {title: string; body: string; path?: string};
type PushFetch = (input: string, init: RequestInit) => Promise<Response>;

// Expo przyjmuje maksymalnie 100 powiadomień na żądanie. Status "ok" oznacza
// przyjęcie przez Expo, a nie potwierdzenie dostarczenia na urządzenie.
export async function sendPushBatches(tokens: string[], notification: PushNotification, send: PushFetch = fetch) {
    let accepted = 0;
    let failed = 0;
    for (let offset = 0; offset < tokens.length; offset += BATCH_SIZE) {
        const batch = tokens.slice(offset, offset + BATCH_SIZE);
        try {
            const response = await send(EXPO_PUSH_URL, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify(batch.map(to => ({
                    to, sound: "default", title: notification.title, body: notification.body,
                    ...(notification.path ? {data: {path: notification.path}} : {}),
                }))),
            });
            if (!response.ok) { failed += batch.length; continue; }
            const payload: unknown = await response.json();
            const data = typeof payload === "object" && payload !== null && "data" in payload ? payload.data : null;
            const tickets = Array.isArray(data) ? data : [];
            for (let index = 0; index < batch.length; index++) {
                const ticket: unknown = tickets[index];
                if (typeof ticket === "object" && ticket !== null && "status" in ticket && ticket.status === "ok") accepted++;
                else failed++;
            }
        } catch { failed += batch.length; }
    }
    return {accepted, failed};
}
