export const LEAFLET_CATEGORIES = [
  "skladnik", "alkohol", "czystosc", "higiena", "napoje_wykluczone",
  "danie_gotowe", "slodycze_przekaski", "pieczywo", "jogurt_danio", "inne_wykluczone", "niepewne",
] as const;

export type LeafletCategory = typeof LEAFLET_CATEGORIES[number];

export const LEAFLET_CATEGORY_MAP = `
MAPA KATEGORII. Każdą znalezioną ofertę przypisz do jednej kategorii k:
ZASADA NADRZĘDNA: uwzględniaj wyłącznie jadalne produkty przeznaczone dla ludzi, które są składnikami używanymi do przygotowania potraw lub wypieków. Sama obecność w gazetce nie oznacza, że produkt się kwalifikuje. Stosuj też wszystkie poniższe wykluczenia nawet wtedy, gdy produkt jest jadalny. Sprawdzaj przeznaczenie produktu, nie samą nazwę marki. Jeżeli nie da się ustalić rodzaju lub przeznaczenia, użyj kategorii niepewne i nie zgaduj.
- skladnik: składniki posiłków, w tym świeże, mrożone, suszone, kiszone i konserwowane warzywa, owoce i grzyby; kasze, ryże, makarony, mąki, zboża, płatki, suche i konserwowe strączki; surowe mięso, drób, ryby, owoce morza i składniki mięsne; jaja, mleko, masło, śmietana, sery i twaróg; oleje, oliwy, przyprawy, zioła, sosy, musztardy, majonezy, octy, buliony, pasty, przeciery, dżemy, orzechy, nasiona, drożdże i składniki wypieków. Surowe ciasto na pierogi lub krokiety to składnik, nie gotowe danie.
- alkohol: wszystkie napoje alkoholowe niezależnie od marki.
- czystosc: wszystkie środki do prania, zmywania, sprzątania i czyszczenia, niezależnie od postaci i marki.
- higiena: kosmetyki oraz produkty do higieny i pielęgnacji ciała, twarzy i włosów.
- napoje_wykluczone: wszystkie wody do picia, niezależnie od marki i rodzaju, w tym źródlane, mineralne, stołowe, gazowane, niegazowane i smakowe; soki, nektary i napoje owocowe przeznaczone do picia, w tym sok pomarańczowy; wszystkie inne napoje gazowane, kawa i herbata. Nie obejmuje mleka, mleka kokosowego ani soku z cytryny lub limonki sprzedawanego jako składnik do potraw.
- danie_gotowe: potrawy gotowe do zjedzenia lub jedynie podgrzania, w tym pierogi, krokiety, pizza, lasagne, gotowe zupy i zupki chińskie. Wyklucz też gotowe zestawy składników do konkretnych potraw, np. włoszczyznę, porcję rosołową, zestaw na rosół lub mieszankę do bigosu, oraz przyprawione lub marynowane mięsa przygotowane do pieczenia, np. kurczaka, boczek lub szynkę w marynacie. Nie wykluczaj zwykłego surowego mięsa ani pojedynczych warzyw.
- slodycze_przekaski: słodycze, batony, wafelki, chipsy, chrupki, pączki, gotowe ciasta i wypieki, m.in. makowiec, sernik, babka, piernik, zawijaniec.
- pieczywo: chleb, bułki i inne pieczywo.
- jogurt_danio: wszystkie jogurty i serki Danio; inne sery, twaróg i śmietana należą do składników.
- inne_wykluczone: wszystkie produkty dla zwierząt, w tym karma, przysmaki i akcesoria, oraz wszystkie niejadalne lub nieprzeznaczone do jedzenia artykuły, m.in. dla domu, ogrodu i kuchni, meble, dekoracje, gadżety, baterie, odzież, zabawki oraz sprzęty. Nazwy lub składniki przypominające żywność nie zmieniają przeznaczenia produktu.
- niepewne: nie da się ustalić rodzaju produktu lub jego zakresu z gazetki.
Kategorie wykluczone mają pierwszeństwo przed ogólną kategorią żywności: gotowe pierogi to danie_gotowe, a nie skladnik. Uwzględniaj składniki i niepewne; pozostałe kategorie pomijaj.
`;

export function isExcludedLeafletCategory(category: unknown): boolean {
  return typeof category === "string" && LEAFLET_CATEGORIES.includes(category as LeafletCategory) &&
    category !== "skladnik" && category !== "niepewne";
}
