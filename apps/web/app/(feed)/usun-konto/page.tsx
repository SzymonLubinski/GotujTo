import Link from "next/link";
import {AccountDeletionSection} from "@/components/web/profile/AccountDeletionSection";

export default function DeleteAccountPage() {
    return (
        <>
            <div aria-hidden className="feed-desktop-background" />
            <main className="relative z-10 h-dvh overflow-y-auto bg-black px-5 pb-32 pt-12 text-white lg:bg-transparent feed-desktop-scrollbar-gutter">
                <article className="mx-auto max-w-3xl space-y-6 leading-7 text-neutral-300">
                    <Link href="/more" className="text-sm text-neutral-400">← Wróć do Więcej</Link>
                    <h1 className="text-4xl font-bold text-white">Usuwanie konta GotujTo</h1>
                    <p>Aby usunąć konto, zaloguj się i skorzystaj z formularza poniżej. Usunięcie jest nieodwracalne.</p>
                    <p>Usuniemy między innymi dane konta, lodówkę, ulubione, komentarze, niezatwierdzone zgłoszenia, ustawienia powiadomień i wpis newslettera. Możesz wybrać, czy zatwierdzone przepisy mają zostać usunięte. Pozostawione przepisy i zatwierdzone wpisy blogowe będą przypisane do GotujTo.</p>
                    <p>Informacje o danych, które mogą być przechowywane z powodów prawnych lub bezpieczeństwa, znajdziesz w <Link href="/polityka-prywatnosci" className="text-lime-300 underline">polityce prywatności</Link>.</p>
                    <p>Jeśli nie masz dostępu do konta lub potrzebujesz pomocy, napisz na <a href="mailto:szymon.lubinski.it@gmail.com" className="text-lime-300 underline">szymon.lubinski.it@gmail.com</a>. Możemy poprosić o informacje niezbędne do potwierdzenia, że konto należy do Ciebie.</p>
                    <h2 className="text-2xl font-bold text-white">Usuwanie danych bez usuwania konta</h2>
                    <p>W profilu GotujTo, w zakładkach Przepisy i Blog, możesz usunąć własne przepisy i wpisy. Możesz też poprosić o usunięcie innych danych, pisząc na <a href="mailto:szymon.lubinski.it@gmail.com" className="text-lime-300 underline">szymon.lubinski.it@gmail.com</a>. W celu ochrony danych możemy poprosić o potwierdzenie, że konto należy do Ciebie.</p>
                    <AccountDeletionSection />
                </article>
            </main>
        </>
    );
}
