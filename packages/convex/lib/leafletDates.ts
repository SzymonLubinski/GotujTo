/** Kalendarz referencyjny w Polsce, przekazywany modelowi jako kontekst. */
export function leafletCalendar(now: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const value = (type: string) => parts.find(part => part.type === type)?.value;
  const year = Number(value("year")), month = Number(value("month")), day = Number(value("day"));
  const base = new Date(Date.UTC(year, month - 1, day));
  const weekdays = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"];
  return Array.from({length: 7}, (_, offset) => {
    const date = new Date(base.getTime() + offset * 86400000);
    return {weekday: weekdays[date.getUTCDay()], date: date.toISOString().slice(0, 10)};
  });
}
