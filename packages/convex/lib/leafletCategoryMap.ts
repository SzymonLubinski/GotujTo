export const LEAFLET_CATEGORIES = [
  "skladnik", "alkohol", "czystosc", "higiena", "napoje_wykluczone",
  "danie_gotowe", "slodycze_przekaski", "pieczywo", "jogurt_danio", "niepewne",
] as const;

export type LeafletCategory = typeof LEAFLET_CATEGORIES[number];

export const LEAFLET_CATEGORY_MAP = `
MAPA KATEGORII. Każdą znalezioną ofertę przypisz do jednej kategorii k:
- skladnik: składniki posiłków, w tym świeże, mrożone, suszone, kiszone i konserwowane warzywa, owoce i grzyby; kasze, ryże, makarony, mąki, zboża, płatki, suche i konserwowe strączki; surowe mięso, drób, ryby, owoce morza i składniki mięsne; jaja, mleko, masło, śmietana, sery i twaróg; oleje, oliwy, przyprawy, zioła, sosy, musztardy, majonezy, octy, buliony, pasty, przeciery, dżemy, orzechy, nasiona, drożdże i składniki wypieków. Surowe ciasto na pierogi lub krokiety to składnik, nie gotowe danie.
- alkohol: wszystkie napoje alkoholowe niezależnie od marki.
- czystosc: wszystkie środki do prania, zmywania, sprzątania i czyszczenia, niezależnie od postaci i marki.
- higiena: kosmetyki oraz produkty do higieny i pielęgnacji ciała, twarzy i włosów.
- napoje_wykluczone: wszystkie napoje gazowane, kawa i herbata; nie obejmuje mleka, mleka kokosowego ani soku z cytryny używanego jako składnik.
- danie_gotowe: potrawy gotowe do zjedzenia lub jedynie podgrzania, w tym pierogi, krokiety, pizza, lasagne, gotowe zupy i zupki chińskie.
- slodycze_przekaski: słodycze, batony, wafelki, chipsy, chrupki, pączki, gotowe ciasta i wypieki, m.in. makowiec, sernik, babka, piernik, zawijaniec.
- pieczywo: chleb, bułki i inne pieczywo.
- jogurt_danio: wszystkie jogurty i serki Danio; inne sery, twaróg i śmietana należą do składników.
- niepewne: nie da się ustalić rodzaju produktu lub jego zakresu z gazetki.
Kategorie wykluczone mają pierwszeństwo przed ogólną kategorią żywności: gotowe pierogi to danie_gotowe, a nie skladnik. Uwzględniaj składniki i niepewne; pozostałe kategorie pomijaj.
`;

export function isExcludedLeafletCategory(category: unknown): boolean {
  return typeof category === "string" && LEAFLET_CATEGORIES.includes(category as LeafletCategory) &&
    category !== "skladnik" && category !== "niepewne";
}
