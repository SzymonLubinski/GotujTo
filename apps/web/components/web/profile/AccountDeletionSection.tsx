"use client";

import {useEffect, useState} from "react";
import Link from "next/link";
import {authClient} from "@/lib/auth-client";
import {AccountDeletionForm} from "./AccountDeletionForm";

export function AccountDeletionSection() {
    const {data: session, isPending, error: sessionError} = authClient.useSession();
    const [credentialAccount, setCredentialAccount] = useState<boolean | null>(null);
    const [loadError, setLoadError] = useState(false);

    useEffect(() => {
        if (!session) return;
        let active = true;
        setCredentialAccount(null);
        setLoadError(false);
        void authClient.listAccounts().then(result => {
            if (!active) return;
            if (result.error || !Array.isArray(result.data)) {
                setLoadError(true);
                return;
            }
            setCredentialAccount(result.data.some(account => account.providerId === "credential"));
        }).catch(() => { if (active) setLoadError(true); });
        return () => { active = false; };
    }, [session?.user.id]);

    if (isPending) return <p>Sprawdzanie sesji…</p>;
    if (sessionError) return <p role="alert">Nie udało się sprawdzić sesji. Odśwież stronę i spróbuj ponownie.</p>;
    if (!session) return <p>Aby usunąć konto, <Link href="/login" className="text-lime-300 underline">zaloguj się</Link>, a następnie wróć na tę stronę.</p>;
    if (loadError) return <p role="alert">Nie udało się sprawdzić metody logowania. Odśwież stronę i spróbuj ponownie.</p>;
    if (credentialAccount === null) return <p>Sprawdzanie metody logowania…</p>;
    return <AccountDeletionForm hasCredentialAccount={credentialAccount} />;
}
