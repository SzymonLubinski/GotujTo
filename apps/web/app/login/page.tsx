import {redirect} from "next/navigation";

import {AuthForm} from "@/components/web/AuthForm";
import {isAuthenticated} from "@/lib/auth-server";

export const metadata = {
    robots: {index: false, follow: false},
    title: "Logowanie",
};

export default async function LoginPage({searchParams}: {searchParams: Promise<{authError?: string}>}) {
    if (await isAuthenticated()) {
        redirect("/profile");
    }

    const {authError} = await searchParams;

    return (
        <main className="flex min-h-dvh items-center justify-center bg-black px-5 py-12 text-white">
            <AuthForm
                mode="login"
                initialError={authError === "google" ? "Nie udało się dokończyć logowania przez Google. Spróbuj ponownie." : undefined}
            />
        </main>
    );
}
