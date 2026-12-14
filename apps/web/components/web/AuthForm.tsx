"use client";

import Link from "next/link";
import {useRouter} from "next/navigation";
import {FormEvent, useEffect, useState} from "react";
import {LoaderCircle} from "lucide-react";

import {authClient} from "@/lib/auth-client";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {TERMS_VERSION} from "@gotujto/shared/data/legal";
import {getAuthErrorMessage} from "@gotujto/shared/data/auth-errors";

type AuthMode = "login" | "register";

type AuthFormProps = {
    mode: AuthMode;
    initialError?: string;
};

function hasErrorCode(error: unknown, code: string) {
    return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export function AuthForm({mode, initialError}: AuthFormProps) {
    const router = useRouter();
    const {data: session, isPending: isSessionPending} = authClient.useSession();
    const isRegistering = mode === "register";
    const [isPending, setIsPending] = useState(false);
    const [error, setError] = useState<string | null>(initialError ?? null);
    const [notice, setNotice] = useState<string | null>(null);
    const [hasAcceptedTerms, setHasAcceptedTerms] = useState(false);
    const [termsError, setTermsError] = useState<string | null>(null);

    useEffect(() => {
        if (!isSessionPending && session) {
            router.replace("/profile");
        }
    }, [isSessionPending, router, session]);

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(null);
        setNotice(null);
        setTermsError(null);

        const form = event.currentTarget;
        const formData = new FormData(form);
        const email = String(formData.get("email") ?? "").trim();
        const password = String(formData.get("password") ?? "");
        const name = String(formData.get("name") ?? "").trim();

        if (isRegistering && !hasAcceptedTerms) {
            setTermsError("Aby utworzyć konto, zaakceptuj Regulamin i Politykę prywatności.");
            return;
        }

        setIsPending(true);

        try {
            if (isRegistering) {
                const result = await authClient.signUp.email({
                    email,
                    name,
                    password,
                    callbackURL: "/profile",
                    ...{gotujtoTermsVersion: TERMS_VERSION},
                });

                if (result.error) {
                    setError(getAuthErrorMessage(result.error));
                    return;
                }

                setNotice("Wysłaliśmy link aktywacyjny. Potwierdź adres e-mail, aby zalogować się do GotujTo.");
                form.reset();
                return;
            }

            const result = await authClient.signIn.email({
                email,
                password,
                rememberMe: true,
                callbackURL: "/profile",
            });

            if (result.error) {
                if (hasErrorCode(result.error, "EMAIL_NOT_VERIFIED")) {
                    router.replace("/verify-email?email=" + encodeURIComponent(email));
                    return;
                }

                setError(getAuthErrorMessage(result.error));
                return;
            }

            router.replace("/profile");
            router.refresh();
        } catch (caughtError) {
            setError(getAuthErrorMessage(caughtError));
        } finally {
            setIsPending(false);
        }
    }

    async function handleGoogleSignIn() {
        setError(null);
        setNotice(null);
        setTermsError(null);

        setIsPending(true);

        try {
            const intentResponse = await fetch("/api/google-auth/intent", {method: "POST"});
            if (!intentResponse.ok) {
                throw new Error("Nie udało się rozpocząć logowania przez Google. Spróbuj ponownie.");
            }
            const {flow} = await intentResponse.json() as {flow: string};

            const result = await authClient.signIn.social({
                provider: "google",
                callbackURL: `/auth/google/callback?flow=${encodeURIComponent(flow)}`,
                additionalData: {gotujtoTermsVersion: TERMS_VERSION},
            });

            if (result.error) {
                setError(getAuthErrorMessage(result.error, "Nie udało się zalogować przez Google. Spróbuj ponownie."));
            }
        } catch (caughtError) {
            setError(getAuthErrorMessage(caughtError, "Nie udało się zalogować przez Google. Spróbuj ponownie."));
        } finally {
            setIsPending(false);
        }
    }

    const title = isRegistering ? "Załóż konto" : "Zaloguj się";
    const submitLabel = isRegistering ? "Utwórz konto" : "Zaloguj się";

    if (isSessionPending || session) {
        return (
            <section aria-live="polite" className="flex w-full max-w-md items-center justify-center rounded-3xl border border-white/10 bg-zinc-950/90 p-12 text-zinc-300 shadow-2xl shadow-black/30 backdrop-blur">
                <LoaderCircle aria-label="Sprawdzanie sesji" className="size-6 animate-spin text-lime-300" />
            </section>
        );
    }

    return (
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-zinc-950/90 p-6 shadow-2xl shadow-black/30 backdrop-blur sm:p-8">
            <h1 className="text-3xl font-bold text-white">{title}</h1>
            <p className="mt-2 text-sm leading-6 text-zinc-400">
                {isRegistering
                    ? "Zapisuj ulubione przepisy i korzystaj z GotujTo na swoich urządzeniach."
                    : "Wróć do swoich przepisów i ustawień GotujTo."}
            </p>

            <form className="mt-7 space-y-5" onSubmit={handleSubmit}>
                {isRegistering && (
                    <div className="space-y-2">
                        <Label htmlFor="name" className="text-zinc-200">Imię lub nazwa</Label>
                        <Input
                            autoComplete="name"
                            className="h-11 border-white/15 bg-black/30 text-white placeholder:text-zinc-500"
                            id="name"
                            name="name"
                            required
                        />
                    </div>
                )}

                <div className="space-y-2">
                    <Label htmlFor="email" className="text-zinc-200">Adres e-mail</Label>
                    <Input
                        autoComplete="email"
                        className="h-11 border-white/15 bg-black/30 text-white placeholder:text-zinc-500"
                        id="email"
                        name="email"
                        required
                        type="email"
                    />
                </div>

                <div className="space-y-2">
                    <Label htmlFor="password" className="text-zinc-200">Hasło</Label>
                    <Input
                        autoComplete={isRegistering ? "new-password" : "current-password"}
                        className="h-11 border-white/15 bg-black/30 text-white placeholder:text-zinc-500"
                        id="password"
                        minLength={8}
                        name="password"
                        required
                        type="password"
                    />
                    {isRegistering && <p className="text-xs text-zinc-500">Co najmniej 8 znaków.</p>}
                </div>

                {isRegistering && (
                    <>
                        <label className="flex cursor-pointer items-start gap-3 text-sm leading-5 text-zinc-300">
                            <input
                                checked={hasAcceptedTerms}
                                className="mt-1 size-4 shrink-0 accent-lime-400"
                                onChange={event => {
                                    setHasAcceptedTerms(event.target.checked);
                                    setTermsError(null);
                                }}
                                type="checkbox"
                            />
                            <span>
                                Rejestrując się e-mailem, akceptuję <Link className="text-lime-300 underline underline-offset-4 hover:text-lime-200" href="/regulamin" target="_blank">Regulamin</Link> oraz <Link className="text-lime-300 underline underline-offset-4 hover:text-lime-200" href="/polityka-prywatnosci" target="_blank">Politykę prywatności</Link>.
                            </span>
                        </label>
                        {termsError && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-3 py-2 text-sm text-red-200">{termsError}</p>}
                    </>
                )}

                {error && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-950/30 px-3 py-2 text-sm text-red-200">{error}</p>}
                {notice && <p role="status" className="rounded-xl border border-lime-400/30 bg-lime-400/10 px-3 py-2 text-sm text-lime-100">{notice}</p>}

                <Button className="h-11 w-full rounded-full bg-lime-400 font-semibold text-black hover:bg-lime-300" disabled={isPending} type="submit">
                    {isPending && <LoaderCircle className="mr-2 size-4 animate-spin" />}
                    {submitLabel}
                </Button>
            </form>

            {!isRegistering && (
                <p className="mt-4 text-right text-sm">
                    <Link className="font-medium text-lime-300 hover:text-lime-200" href="/forgot-password">
                        Nie pamiętasz hasła?
                    </Link>
                </p>
            )}

            <div className="my-6 flex items-center gap-3 text-xs text-zinc-500">
                <span className="h-px flex-1 bg-white/10" />
                lub
                <span className="h-px flex-1 bg-white/10" />
            </div>

            <Button className="h-11 w-full gap-3 rounded-full border-zinc-300 bg-white font-medium text-zinc-900 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-300 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-100 dark:hover:text-zinc-900" disabled={isPending} onClick={handleGoogleSignIn} type="button" variant="outline">
                <svg aria-hidden="true" className="size-5" viewBox="0 0 48 48">
                    <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11c-.5 2.5-1.9 4.7-4.1 6.1v5.1h6.6c3.9-3.6 6.1-8.8 6.1-14.9Z" />
                    <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 1.9-6.9 1.9-5.3 0-9.9-3.6-11.5-8.5H5.7v5.3C9.1 39.4 16 44 24 44Z" />
                    <path fill="#FBBC05" d="M12.5 27.4a12 12 0 0 1 0-7.7v-5.3H5.7a20 20 0 0 0 0 18.3l6.8-5.3Z" />
                    <path fill="#EA4335" d="M24 12.1c3 0 5.7 1 7.8 3l5.8-5.8A19.4 19.4 0 0 0 24 4 20 20 0 0 0 5.7 14.4l6.8 5.3c1.6-4.9 6.2-7.6 11.5-7.6Z" />
                </svg>
                Kontynuuj przez Google
            </Button>

            <p className="mt-3 text-center text-xs leading-5 text-zinc-400">
                Kontynuując przez Google, akceptujesz <Link className="font-semibold text-lime-300 underline underline-offset-4" href="/regulamin" target="_blank">Regulamin GotujTo</Link>. Informacje o przetwarzaniu danych znajdziesz w <Link className="font-semibold text-lime-300 underline underline-offset-4" href="/polityka-prywatnosci" target="_blank">Polityce prywatności</Link>.
            </p>

            <p className="mt-6 text-center text-sm text-zinc-400">
                {isRegistering ? "Masz już konto?" : "Nie masz jeszcze konta?"}{" "}
                <Link className="font-semibold text-lime-300 hover:text-lime-200" href={isRegistering ? "/login" : "/register"}>
                    {isRegistering ? "Zaloguj się" : "Załóż konto"}
                </Link>
            </p>
        </section>
    );
}
