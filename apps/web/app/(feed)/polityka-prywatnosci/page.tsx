import Link from "next/link";
import {AnalyticsConsentSettingsButton} from "@/components/web/AnalyticsConsentSettingsButton";

const LAST_UPDATED = "27 listopada 2026 r.";
const CONTACT_EMAIL = "szymon.lubinski.it@gmail.com";

export default function PrivacyPolicyPage() {
    return (
        <>
            <div aria-hidden className="feed-desktop-background" />
            <main className="relative z-10 h-dvh overflow-y-auto bg-black px-5 pb-32 pt-12 text-white lg:bg-transparent feed-desktop-scrollbar-gutter">
                <article className="mx-auto w-full max-w-3xl">
                    <Link href="/more" className="text-sm text-neutral-400 transition-colors hover:text-white">
                        ← Wróć do Więcej
                    </Link>
                    <header className="mt-7 border-b border-white/10 pb-8">
                        <p className="text-sm font-semibold uppercase tracking-wider text-lime-400">GotujTo</p>
                        <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">Polityka prywatności</h1>
                        <p className="mt-4 text-sm text-neutral-400">Ostatnia aktualizacja: {LAST_UPDATED}</p>
                    </header>

                    <div className="space-y-10 pt-8 text-neutral-300">
                        <Section title="1. Administrator danych">
                            <p>
                                Administratorem danych osobowych jest Szymon Lubiński, prowadzący serwis GotujTo
                                (&bdquo;Administrator&rdquo;). W sprawach dotyczących prywatności oraz realizacji praw
                                związanych z danymi osobowymi można skontaktować się pod adresem: {" "}
                                <a className="text-lime-300 underline underline-offset-4 hover:text-lime-200" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
                            </p>
                        </Section>

                        <Section title="2. Jakie dane przetwarzamy">
                            <p>Ta polityka dotyczy strony internetowej i aplikacji mobilnej GotujTo. W zależności od sposobu korzystania z Serwisu możemy przetwarzać:</p>
                            <ul>
                                <li>dane konta: adres e-mail, nazwę wyświetlaną, identyfikator konta, informacje o metodzie logowania oraz dane niezbędne do obsługi sesji;</li>
                                <li>informację o akceptacji Regulaminu: wersję dokumentu i datę akceptacji;</li>
                                <li>w przypadku logowania hasłem — hasło w postaci zabezpieczonej przez system uwierzytelniania, a nie w postaci jawnej;</li>
                                <li>opcjonalny avatar oraz treści dodane przez użytkownika, w tym przepisy, wpisy blogowe, komentarze, zdjęcia i materiały wideo;</li>
                                <li>ustawienia newslettera i powiadomień push, a po ich włączeniu także identyfikator urządzenia potrzebny do dostarczenia powiadomień;</li>
                                <li>informacje o blokadach użytkowników i zgłoszeniach treści lub profili, służące moderacji i bezpieczeństwu społeczności;</li>
                                <li>dane dotyczące korzystania z funkcji konta: ulubione przepisy i wpisy, produkty zapisane w lodówce oraz status zgłoszeń do weryfikacji;</li>
                                <li>dane podane w formularzu kontaktowym: opcjonalny adres e-mail, treść wiadomości, kategorię zgłoszenia oraz — w przypadku zgłoszenia błędu — nazwę, identyfikator i adres przepisu;</li>
                                <li>techniczne dane związane z żądaniem, w tym adres IP przetwarzany przez infrastrukturę Serwisu;</li>
                                <li>jednokierunkowy skrót kryptograficzny adresu IP, używany wyłącznie do ograniczania nadużyć formularza kontaktowego. Nie zapisujemy w tym celu surowego adresu IP.</li>
                            </ul>
                        </Section>

                        <Section title="3. Cele i podstawy przetwarzania">
                            <ul>
                                <li>utworzenie i prowadzenie konta, logowanie, weryfikacja adresu e-mail, reset hasła, ochrona konta oraz udostępnienie funkcji konta — wykonanie umowy o świadczenie usługi elektronicznej (art. 6 ust. 1 lit. b RODO);</li>
                                <li>udokumentowanie akceptacji Regulaminu - prawnie uzasadniony interes Administratora polegający na wykazaniu warunków korzystania z Serwisu (art. 6 ust. 1 lit. f RODO);</li>
                                <li>wysyłka newslettera z propozycjami przepisów i informacji o promocjach — na podstawie dobrowolnej zgody (art. 6 ust. 1 lit. a RODO); zgodę można cofnąć w ustawieniach konta albo korzystając z linku w wiadomości;</li>
                                <li>powiadomienia push o promocjach i aktywności dotyczącej treści użytkownika — po ich dobrowolnym włączeniu w ustawieniach konta oraz udzieleniu wymaganej zgody systemu urządzenia (art. 6 ust. 1 lit. a RODO); można je wyłączyć w ustawieniach konta lub urządzenia;</li>
                                <li>analityka ruchu Google Analytics - dobrowolna zgoda na cookies analityczne (art. 6 ust. 1 lit. a RODO);</li>
                                <li>obsługa logowania przez Google — wykonanie umowy o świadczenie usługi elektronicznej; Google jest odrębnym dostawcą tej metody logowania;</li>
                                <li>publikacja avatara, nazwy wyświetlanej, zatwierdzonych przepisów, wpisów blogowych i komentarzy — wykonanie umowy o świadczenie usługi elektronicznej oraz prawnie uzasadniony interes Administratora polegający na prowadzeniu społeczności Serwisu (art. 6 ust. 1 lit. b i f RODO);</li>
                                <li>moderacja treści i zapobieganie naruszeniom prawa lub nadużyciom — prawnie uzasadniony interes Administratora (art. 6 ust. 1 lit. f RODO);</li>
                                <li>obsługa wiadomości i zgłoszeń błędów — prawnie uzasadniony interes Administratora polegający na komunikacji z użytkownikiem i poprawianiu Serwisu (art. 6 ust. 1 lit. f RODO);</li>
                                <li>ochrona formularza kontaktowego przed spamem i nadużyciami — prawnie uzasadniony interes Administratora (art. 6 ust. 1 lit. f RODO);</li>
                                <li>zapewnienie działania, bezpieczeństwa i rozliczalności Serwisu — prawnie uzasadniony interes Administratora (art. 6 ust. 1 lit. f RODO).</li>
                            </ul>
                        </Section>

                        <Section title="4. Okres przechowywania">
                            <ul>
                                <li>dane konta przechowujemy przez okres posiadania konta, a po jego usunięciu tylko te dane, których zachowanie jest niezbędne do zabezpieczenia roszczeń, rozliczalności lub wykonania obowiązków prawnych, przez okres potrzebny do realizacji tych celów;</li>
                                <li>adres na liście newslettera przechowujemy do czasu wyłączenia newslettera lub usunięcia konta; ustawienia powiadomień i identyfikatory urządzeń powiązane z kontem — do jego usunięcia;</li>
                                <li>produkty w lodówce, ulubione, komentarze, niezatwierdzone zgłoszenia, ustawienia powiadomień, wpis newslettera, identyfikatory powiadomień push oraz powiązane blokady i zgłoszenia profilu są usuwane wraz z usunięciem konta;</li>
                                <li>zatwierdzone wpisy blogowe mogą pozostać opublikowane po usunięciu konta. Przy usuwaniu konta użytkownik decyduje, czy zatwierdzone przepisy mają pozostać w Serwisie. Zachowane treści są przypisywane do GotujTo, bez powiązania z usuniętym profilem;</li>
                                <li>wiadomości z formularza kontaktowego przechowujemy przez czas potrzebny do obsługi sprawy, a następnie przez okres niezbędny do rozliczalności lub ustalenia, dochodzenia albo obrony roszczeń, jeśli zachodzi taka potrzeba;</li>
                                <li>usunięcie rekordu ogranicznika formularza zawierającego skrót IP jest zaplanowane po upływie 24 godzin; wykonanie może się opóźnić z przyczyn technicznych;</li>
                                <li>dane techniczne w logach usługodawców infrastruktury są przechowywane zgodnie z ich ustawieniami i politykami prywatności.</li>
                            </ul>
                        </Section>

                        <Section title="5. Odbiorcy danych">
                            <p>Korzystamy z dostawców technicznych, którzy przetwarzają dane wyłącznie w zakresie koniecznym do działania Serwisu:</p>
                            <ul>
                                <li>Vercel — hosting i obsługa działania strony;</li>
                                <li>Convex — baza danych, funkcje serwerowe, obsługa kont i ogranicznik formularza;</li>
                                <li>Brevo — wysyłka newslettera do osób, które włączyły jego otrzymywanie;</li>
                                <li>Expo oraz dostawcy usług powiadomień urządzenia, w tym Google — dostarczanie powiadomień push po ich włączeniu;</li>
                                <li>Resend — wysyłka wiadomości z formularza kontaktowego oraz wiadomości związanych z kontem, w tym aktywacji i resetu hasła;</li>
                                <li>Google - logowanie za pośrednictwem konta Google, jeżeli użytkownik wybierze tę metodę, oraz Google Analytics - wyłącznie po wyrażeniu zgody na cookies analityczne;</li>
                                <li>Cloudflare R2 — przechowywanie materiałów wideo i avatarów.</li>
                            </ul>
                            <p>Nie sprzedajemy danych osobowych. Nie wykorzystujemy ich do reklamy behawioralnej ani do podejmowania zautomatyzowanych decyzji wywołujących skutki prawne wobec użytkownika.</p>
                        </Section>

                        <Section title="6. Przekazywanie danych poza EOG">
                            <p>Niektórzy dostawcy infrastruktury mogą przetwarzać dane poza Europejskim Obszarem Gospodarczym. Jeżeli ma to miejsce, przekazanie odbywa się na zasadach przewidzianych przez RODO, na przykład na podstawie decyzji Komisji Europejskiej stwierdzającej odpowiedni stopień ochrony albo odpowiednich zabezpieczeń umownych. Informacje o zabezpieczeniach stosowanych dla danego przekazania oraz sposobie uzyskania ich kopii można otrzymać, kontaktując się z Administratorem.</p>
                        </Section>

                        <Section title="7. Pamięć urządzenia, zdjęcia i filmy">
                            <p>Aplikacja mobilna przechowuje informacje potrzebne do utrzymania sesji na urządzeniu. Jeśli wybierzesz zdjęcie lub film z biblioteki urządzenia, aplikacja przetwarza wybrany plik, aby umożliwić dodanie avatara, przepisu lub wpisu. Uprawnieniami do zdjęć i powiadomień możesz zarządzać w ustawieniach urządzenia.</p>
                            <p>Odtwarzanie dźwięku w filmach nie wymaga dostępu do mikrofonu. Aplikacja nie służy do nagrywania głosu użytkownika.</p>
                        </Section>

                        <Section title="8. Cookies i pamięć przeglądarki">
                            <p>Po wyrażeniu dobrowolnej zgody Serwis używa Google Analytics do zbiorczego pomiaru ruchu i ulepszania Serwisu. Zgoda nie jest domyślnie zaznaczona i można jej odmówić; odmowa nie ogranicza dostępu do Serwisu.</p>
                            <p>Wybór dotyczący cookies analitycznych zapisujemy w przeglądarce przez 6 miesięcy albo do czasu zmiany ustawień lub wyczyszczenia danych przeglądarki.</p>
                            <p>Po zalogowaniu Serwis korzysta z niezbędnych technicznie plików cookie lub podobnych mechanizmów sesyjnych, aby utrzymać sesję, zabezpieczyć konto i obsłużyć logowanie. Bez nich funkcje konta nie mogłyby działać prawidłowo.</p>
                            <p>Dla działania części funkcji Serwis może wykorzystywać <code>sessionStorage</code> przeglądarki, np. do zapamiętania wybranych sklepów lub miejsca powrotu na feedzie. Dane te pozostają na urządzeniu użytkownika i nie są wykorzystywane do śledzenia między stronami. Można je usunąć w ustawieniach przeglądarki.</p>
                            <AnalyticsConsentSettingsButton />
                        </Section>

                        <Section title="9. Twoje prawa">
                            <p>W granicach przewidzianych prawem przysługuje Ci prawo do:</p>
                            <ul>
                                <li>dostępu do danych i otrzymania ich kopii;</li>
                                <li>sprostowania danych;</li>
                                <li>usunięcia danych lub ograniczenia ich przetwarzania;</li>
                                <li>wniesienia sprzeciwu wobec przetwarzania opartego na uzasadnionym interesie;</li>
                                <li>przenoszenia danych w przypadkach przewidzianych przez RODO;</li>
                                <li>cofnięcia zgody w dowolnej chwili, bez wpływu na zgodność z prawem przetwarzania przed jej cofnięciem;</li>
                                <li>wniesienia skargi do Prezesa Urzędu Ochrony Danych Osobowych.</li>
                            </ul>
                            <p>Aby skorzystać z tych praw, napisz na {" "}<a className="text-lime-300 underline underline-offset-4 hover:text-lime-200" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.</p>
                        </Section>

                        <Section title="10. Profile publiczne i treści społecznościowe">
                            <p>Po zatwierdzeniu przepisu lub wpisu blogowego nazwa wyświetlana autora i avatar są widoczne publicznie przy treści oraz na stronie jego publicznego profilu. Adres e-mail, dane logowania, lodówka i ulubione nie są publicznie widoczne.</p>
                            <p>Komentarze są widoczne publicznie wraz z nazwą wyświetlaną autora. Przed opublikowaniem komentarza lub innej treści nie należy podawać danych osobowych, których użytkownik nie chce upublicznić, ani danych osób trzecich bez odpowiedniej podstawy.</p>
                        </Section>

                        <Section title="11. Usunięcie konta">
                            <p>Konto można usunąć w ustawieniach profilu w aplikacji lub na stronie. Szczegóły, w tym informacje o danych usuwanych i pozostawionych po usunięciu konta, znajdują się na <Link href="/usun-konto" className="text-lime-300 underline underline-offset-4">stronie usuwania konta</Link>.</p>
                        </Section>

                        <Section title="12. Zmiany polityki">
                            <p>Polityka może być aktualizowana, gdy zmieni się sposób działania Serwisu, zakres przetwarzania danych lub przepisy prawa. Aktualna wersja jest zawsze dostępna pod tym adresem.</p>
                        </Section>
                    </div>
                </article>
            </main>
        </>
    );
}

function Section({title, children}: {title: string; children: React.ReactNode}) {
    return (
        <section className="space-y-4">
            <h2 className="text-xl font-semibold text-white">{title}</h2>
            <div className="space-y-4 leading-7 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6 [&_code]:rounded [&_code]:bg-white/10 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-sm [&_code]:text-white">
                {children}
            </div>
        </section>
    );
}
