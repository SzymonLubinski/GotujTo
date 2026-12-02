import {randomBytes, timingSafeEqual} from "node:crypto";

export const googleFlowCookie = process.env.NODE_ENV === "production"
    ? "__Host-gotujto-google-flow"
    : "gotujto-google-flow";

export function newGoogleFlow() {
    return randomBytes(32).toString("hex");
}

export function matchesGoogleFlow(actual: string | null, expected: string | undefined) {
    if (!actual || !expected || !/^[a-f0-9]{64}$/.test(actual) || !/^[a-f0-9]{64}$/.test(expected)) {
        return false;
    }

    return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}
