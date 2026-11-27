import Link from "next/link";

export default function DeleteAccountPage() {
    return (
        <>
            <div aria-hidden className="feed-desktop-background" />
            <main className="relative z-10 h-dvh overflow-y-auto bg-black px-5 pb-32 pt-12 text-white lg:bg-transparent feed-desktop-scrollbar-gutter">
                <article className="mx-auto max-w-3xl space-y-6 leading-7 text-neutral-300">
                    <Link href="/more" className="text-sm text-neutral-400">← Wróć do Więcej</Link>
                    <h1 className="text-4xl font-bold text-white">Usuwanie konta GotujTo</h1>
                    <p>Konto możesz usunąć w aplikacji mobilnej lub na stronie internetowej GotujTo. Usunięcie jest nieodwracalne.</p>
                    <ol className="list-decimal space-y-2 pl-6">
                        <li>Zaloguj się na konto, które chcesz usunąć.</li>
                        <li>Otwórz profil i wybierz zakładkę Ustawienia.</li>
                        <li>Wybierz „Usuwanie konta”, zapoznaj się z informacjami i potwierdź usunięcie.</li>
                    </ol>
                    <p>Usuniemy między innymi dane konta, lodówkę, ulubione, komentarze, niezatwierdzone zgłoszenia, ustawienia powiadomień i wpis newslettera. Możesz wybrać, czy zatwierdzone przepisy mają zostać usunięte. Pozostawione przepisy i zatwierdzone wpisy blogowe będą przypisane do GotujTo.</p>
                    <p>Informacje o danych, które mogą być przechowywane z powodów prawnych lub bezpieczeństwa, znajdziesz w <Link href="/polityka-prywatnosci" className="text-lime-300 underline">polityce prywatności</Link>.</p>
                    <p>Jeśli nie masz dostępu do konta lub potrzebujesz pomocy, napisz na <a href="mailto:szymon.lubinski.it@gmail.com" className="text-lime-300 underline">szymon.lubinski.it@gmail.com</a>. Możemy poprosić o informacje niezbędne do potwierdzenia, że konto należy do Ciebie.</p>
                    <Link href="/profile" className="inline-block rounded-full bg-lime-400 px-6 py-3 font-semibold text-neutral-950">Przejdź do profilu</Link>
                </article>
            </main>
        </>
    );
}
