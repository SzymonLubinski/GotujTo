import {createClient, type GenericCtx} from "@convex-dev/better-auth";
import {convex, crossDomain} from "@convex-dev/better-auth/plugins";
import {requireRunMutationCtx} from "@convex-dev/better-auth/utils";
import {betterAuth, type BetterAuthOptions} from "better-auth/minimal";
import {createAuthMiddleware, getOAuthState} from "better-auth/api";
import {expo} from "@better-auth/expo";

import {components, internal} from "./_generated/api";
import type {DataModel} from "./_generated/dataModel";
import {TERMS_VERSION} from "../shared/data/legal";
import {query} from "./_generated/server";
import authConfig from "./auth.config";
import {withConvexVerificationCompatibility} from "./authAdapterCompatibility";

const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;

async function sendVerificationEmail({
    email,
    name,
    verificationUrl,
}: {
    email: string;
    name: string;
    verificationUrl: string;
}) {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;

    if (!apiKey || !from) {
        throw new Error("Brakuje konfiguracji wysyłki e-maili aktywacyjnych.");
    }

    const greetingName = name ? ` ${name}` : "";
    const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            from,
            to: [email],
            subject: "Potwierdź adres e-mail w GotujTo",
            text: `Cześć${greetingName}!\n\nPotwierdź swój adres e-mail w GotujTo, otwierając link:\n${verificationUrl}\n\nJeśli nie zakładałeś konta, zignoruj tę wiadomość.`,
            html: `<p>Cześć${greetingName}!</p><p>Potwierdź swój adres e-mail w GotujTo:</p><p><a href="${verificationUrl}">Aktywuj konto</a></p><p>Jeśli nie zakładałeś konta, zignoruj tę wiadomość.</p>`,
        }),
    });

    if (!response.ok) {
        console.error("Nie udało się wysłać e-maila aktywacyjnego.", {
            status: response.status,
        });
        throw new Error("Nie udało się wysłać e-maila aktywacyjnego.");
    }
}

async function sendPasswordResetEmail({
    email,
    name,
    resetUrl,
}: {
    email: string;
    name: string;
    resetUrl: string;
}) {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;

    if (!apiKey || !from) {
        throw new Error("Brakuje konfiguracji wysylki e-maili resetujacych haslo.");
    }

    const greetingName = name ? ` ${name}` : "";
    const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            from,
            to: [email],
            subject: "Reset hasla w GotujTo",
            text: `Czesc${greetingName}!\n\nAby ustawic nowe haslo do GotujTo, otworz link:\n${resetUrl}\n\nJesli nie prosiles o reset hasla, zignoruj te wiadomosc.`,
            html: `<p>Czesc${greetingName}!</p><p>Aby ustawic nowe haslo do GotujTo, otworz ponizszy link:</p><p><a href="${resetUrl}">Ustaw nowe haslo</a></p><p>Jesli nie prosiles o reset hasla, zignoruj te wiadomosc.</p>`,
        }),
    });

    if (!response.ok) {
        console.error("Nie udalo sie wyslac e-maila resetujacego haslo.", {
            status: response.status,
        });
        throw new Error("Nie udalo sie wyslac e-maila resetujacego haslo.");
    }
}

export const authComponent = createClient<DataModel>(components.betterAuth);

export const createAuthOptions = (ctx: GenericCtx<DataModel>) =>
    ({
        appName: "GotujTo",
        baseURL: process.env.CONVEX_SITE_URL,
        // Expo buduje adres proxy OAuth na podstawie baseURL. Bez niego
        // Better Auth nie przekazuje sesji po callbacku Google do SecureStore.
        // Klient WWW korzysta nadal z proxy oraz trustedOrigins poniżej.
        trustedOrigins: [
            ...(process.env.SITE_URL ? [process.env.SITE_URL] : []),
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            // Expo Web runs locally on port 8081. These origins are needed
            // for the browser's CORS preflight before calling the Convex site.
            "http://localhost:8081",
            "http://127.0.0.1:8081",
            "mobile://",
            "mobile://*",
        ],
        secret: process.env.BETTER_AUTH_SECRET,
        database: withConvexVerificationCompatibility(authComponent.adapter(ctx)),
        rateLimit: {
            enabled: true,
            storage: "database",
            window: 60,
            max: 30,
            customRules: {
                "/sign-up/email": {
                    window: 60 * 60,
                    max: 2,
                },
                "/sign-in/email": {
                    window: 30 * 60,
                    max: 10,
                },
                "/request-password-reset": {
                    window: 60 * 60,
                    max: 3,
                },
                "/send-verification-email": {
                    window: 60 * 60,
                    max: 3,
                },
            },
        },
        databaseHooks: {
            user: {
                create: {
                    after: async (user, context) => {
                        if (context?.path !== "/sign-up/email") return;

                        const body = context.body as {gotujtoTermsVersion?: unknown} | undefined;
                        if (body?.gotujtoTermsVersion !== TERMS_VERSION) return;

                        await requireRunMutationCtx(ctx).runMutation(internal.legal.recordAuthAcceptance, {
                            userId: user.id,
                            termsVersion: TERMS_VERSION,
                            acceptanceMethod: "email_checkbox",
                        });
                    },
                },
            },
        },
        emailAndPassword: {
            enabled: true,
            maxPasswordLength: 128,
            minPasswordLength: 8,
            requireEmailVerification: true,
            revokeSessionsOnPasswordReset: true,
            sendResetPassword: async ({user, url}) => {
                await sendPasswordResetEmail({
                    email: user.email,
                    name: user.name,
                    resetUrl: url,
                });
            },
        },
        emailVerification: {
            autoSignInAfterVerification: true,
            expiresIn: 60 * 60,
            sendOnSignIn: false,
            sendOnSignUp: true,
            sendVerificationEmail: async ({user, url}) => {
                await sendVerificationEmail({
                    email: user.email,
                    name: user.name,
                    verificationUrl: url,
                });
            },
        },
        user: {
            changeEmail: {
                enabled: true,
            },
            deleteUser: {
                enabled: true,
                beforeDelete: async (user) => {
                    const mutationCtx = requireRunMutationCtx(ctx);

                    await mutationCtx.runMutation(internal.userDashboard.completeAccountDeletion, {
                        userId: user.id,
                    });
                },
            },
        },
        socialProviders:
            googleClientId && googleClientSecret
                ? {
                    google: {
                        clientId: googleClientId,
                        clientSecret: googleClientSecret,
                        // OAuth w aplikacji natywnej musi wrócić bezpośrednio
                        // do Convex Site, gdzie wtyczka Expo dołącza cookie do
                        // deep linku. Ten adres jest zarejestrowany w Google.
                        redirectURI: process.env.CONVEX_SITE_URL
                            ? `${process.env.CONVEX_SITE_URL}/api/auth/callback/google`
                            : undefined,
                    },
                }
                : undefined,
        plugins: [
            convex({authConfig}),
            expo(),
            ...(process.env.SITE_URL
                ? [crossDomain({siteUrl: process.env.SITE_URL})]
                : []),
            {
                id: "gotujto-google-terms",
                hooks: {
                    after: [{
                        matcher: context => context.path === "/sign-in/social" || (context.path?.startsWith("/callback") ?? false),
                        handler: createAuthMiddleware(async context => {
                            const newSession = context.context.newSession;
                            if (!newSession) return;

                            const body = context.body as {
                                provider?: unknown;
                                idToken?: unknown;
                                additionalData?: {gotujtoTermsVersion?: unknown};
                            } | undefined;
                            let termsVersion: unknown;

                            if (context.path === "/sign-in/social" && body?.provider === "google" && body.idToken) {
                                termsVersion = body.additionalData?.gotujtoTermsVersion;
                            } else if (context.path?.startsWith("/callback") && context.params?.id === "google") {
                                termsVersion = (await getOAuthState())?.gotujtoTermsVersion;
                            }

                            if (termsVersion !== TERMS_VERSION) return;

                            await requireRunMutationCtx(ctx).runMutation(internal.legal.recordAuthAcceptance, {
                                userId: newSession.user.id,
                                termsVersion: TERMS_VERSION,
                                acceptanceMethod: "google_continue",
                            });
                        }),
                    }],
                },
            },
            // Tymczasowa diagnostyka OAuth dla APK. Loguje wyłącznie booleany,
            // bez tokenów, adresów e-mail, ciasteczek ani adresów URL.
            {
                id: "gotujto-expo-oauth-diagnostics",
                hooks: {
                    after: [{
                        matcher: context => context.path === "/sign-in/social",
                        handler: createAuthMiddleware(async context => {
                            const requestHeaders = context.request?.headers ?? context.headers;
                            const responseHeaders = context.context.responseHeaders;

                            console.warn("Google OAuth diagnostic: sign-in response", {
                                hasExpoOrigin: Boolean(requestHeaders?.get("expo-origin")),
                                hasLocation: Boolean(responseHeaders?.get("location")),
                                hasSetCookie: Boolean(responseHeaders?.get("set-cookie")),
                            });
                        }),
                    }, {
                        matcher: context => context.path === "/expo-authorization-proxy",
                        handler: createAuthMiddleware(async context => {
                            const responseHeaders = context.context.responseHeaders;

                            console.warn("Google OAuth diagnostic: Expo proxy response", {
                                hasLocation: Boolean(responseHeaders?.get("location")),
                                hasSetCookie: Boolean(responseHeaders?.get("set-cookie")),
                            });
                        }),
                    }, {
                        matcher: context => context.path?.startsWith("/callback") ?? false,
                        handler: createAuthMiddleware(async context => {
                            const location = context.context.responseHeaders?.get("location");
                            const setCookie = context.context.responseHeaders?.get("set-cookie");
                            let redirectProtocol: string | null = null;
                            let redirectHasCookie = false;
                            let isTrustedRedirect = false;

                            if (location) {
                                try {
                                    const redirectUrl = new URL(location);

                                    redirectProtocol = redirectUrl.protocol;
                                    redirectHasCookie = redirectUrl.searchParams.has("cookie");
                                    isTrustedRedirect = context.context.isTrustedOrigin(location);
                                } catch {
                                    // Zostawiamy null, jeśli odpowiedź nie zawiera prawidłowego URL.
                                }
                            }

                            console.warn("Google OAuth diagnostic: callback response", {
                                hasLocation: Boolean(location),
                                hasSetCookie: Boolean(setCookie),
                                hasSessionCookie: Boolean(setCookie?.includes("session_token")),
                                redirectProtocol,
                                redirectHasCookie,
                                isTrustedRedirect,
                            });
                        }),
                    }],
                },
            },
        ],
    }) satisfies BetterAuthOptions;

export const createAuth = (ctx: GenericCtx<DataModel>) =>
    betterAuth(createAuthOptions(ctx));

export const getCurrentUser = query({
    args: {},
    handler: async (ctx) => authComponent.getAuthUser(ctx),
});
