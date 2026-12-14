import Link from "next/link";
import {ContactFormSheet} from "@/components/web/contact/ContactFormSheet";

const LINKS = {
    instagram:
        "https://www.instagram.com/gotujto/",
    facebook:
        "https://www.facebook.com/gotujtocom/",
};

export default function MorePage() {
    return (
        <>
            <div aria-hidden className="feed-desktop-background" />

            <main className="relative z-10 h-dvh overflow-y-auto bg-black px-5 pb-32 pt-12 text-white lg:bg-transparent feed-desktop-scrollbar-gutter">
                <div className="mx-auto w-full max-w-md">
                <h1 className="text-4xl font-bold">
                    Więcej
                </h1>

                <p className="mt-3 text-neutral-400">
                    Informacje o GotujTo, kontakt oraz
                    ustawienia aplikacji.
                </p>

                <SectionTitle>
                    O GotujTo
                </SectionTitle>

                <section className="rounded-2xl border border-white/10 bg-white/5 p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-orange-500/15 text-xl text-orange-400">
                        i
                    </div>

                    <h2 className="mt-4 text-2xl font-bold">
                        GotujTo
                    </h2>

                    <p className="mt-3 leading-7 text-neutral-400">
                        GotujTo pomaga odkrywać przepisy,
                        wykorzystywać produkty znajdujące
                        się w lodówce oraz znajdować
                        kulinarne inspiracje dopasowane
                        do Ciebie.
                    </p>
                </section>

                <SectionTitle>
                    Informacje prawne
                </SectionTitle>

                <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/5">
                    <MenuLink
                        href="/recipes"
                        title="Wszystkie przepisy"
                        description="Przegladaj pelna liste przepisow."
                    />

                    <div className="ml-5 h-px bg-white/10" />

                    <MenuLink
                        href="/polityka-prywatnosci"
                        title="Polityka prywatności"
                        description="Dowiedz się, jak przetwarzamy dane."
                    />

                    <div className="ml-5 h-px bg-white/10" />

                    <MenuLink
                        href="/regulamin"
                        title="Regulamin"
                        description="Zasady korzystania z aplikacji."
                    />
                </section>

                <SectionTitle>
                    Kontakt
                </SectionTitle>

                <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/5">
                    <ContactFormSheet>
                        <button
                            type="button"
                            className="flex min-h-20 w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-white/5"
                        >
                            <div className="flex-1">
                                <h3 className="font-medium">
                                    Napisz do nas
                                </h3>

                                <p className="mt-1 text-sm text-neutral-500">
                                    Wyślij pytanie, opinię lub zgłoszenie.
                                </p>
                            </div>

                            <span aria-hidden className="text-neutral-600">
                                →
                            </span>
                        </button>
                    </ContactFormSheet>
                </section>

                <SectionTitle>
                    Media społecznościowe
                </SectionTitle>

                <section className="grid gap-3 sm:grid-cols-2">
                    <a
                        href={LINKS.instagram}
                        target="_blank"
                        rel="noreferrer"
                        className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-orange-500 font-semibold transition-colors hover:bg-orange-400"
                    >
                        <svg aria-hidden="true" focusable="false" className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="5" />
                            <circle cx="12" cy="12" r="4" />
                            <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                        </svg>
                        Instagram
                    </a>

                    <a
                        href={LINKS.facebook}
                        target="_blank"
                        rel="noreferrer"
                        className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-blue-600 font-semibold transition-colors hover:bg-blue-500"
                    >
                        <svg aria-hidden="true" focusable="false" className="size-5" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M13.5 21v-8h2.7l.4-3h-3.1V8.1c0-.9.3-1.6 1.6-1.6H17V3.8c-.3 0-1.4-.1-2.6-.1-2.6 0-4.4 1.6-4.4 4.5V10H7v3h3v8h3.5Z" />
                        </svg>
                        Facebook
                    </a>
                </section>

                </div>
            </main>
        </>
    );
}

type SectionTitleProps = {
    children: React.ReactNode;
};

function SectionTitle({
                          children,
                      }: SectionTitleProps) {
    return (
        <h2 className="mb-3 mt-10 text-sm font-semibold uppercase tracking-wider text-neutral-500">
            {children}
        </h2>
    );
}

type MenuLinkProps = {
    href: string;
    title: string;
    description: string;
};

function MenuLink({
                      href,
                      title,
                      description,
                  }: MenuLinkProps) {
    return (
        <Link
            href={href}
            className="flex min-h-20 items-center gap-4 px-5 py-4 transition-colors hover:bg-white/5"
        >
            <div className="flex-1">
                <h3 className="font-medium">
                    {title}
                </h3>

                <p className="mt-1 text-sm text-neutral-500">
                    {description}
                </p>
            </div>

            <span
                aria-hidden
                className="text-neutral-600"
            >
                →
            </span>
        </Link>
    );
}
