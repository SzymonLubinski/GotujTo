const WARSAW = "Europe/Warsaw";
const localParts = new Intl.DateTimeFormat("en-US", {
    timeZone: WARSAW,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
});

/** Read the calendar day from a date or datetime-local field without using the server timezone. */
export function dealCalendarDay(value: string): string | null {
    const match = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?)?$/.exec(value);
    if (!match) return null;
    const day = match[1];
    const date = new Date(`${day}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

/** Resolve a local Warsaw midnight to an instant, including DST changes. */
function warsawMidnight(day: string): number {
    const target = new Date(`${day}T00:00:00.000Z`).getTime();
    let instant = target;
    for (let attempt = 0; attempt < 4; attempt++) {
        const parts = localParts.formatToParts(new Date(instant));
        const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value);
        const apparent = Date.UTC(read("year"), read("month") - 1, read("day"), read("hour"), read("minute"), read("second"));
        const difference = target - apparent;
        if (difference === 0) return instant;
        instant += difference;
    }
    throw new Error("Nie udało się ustalić północy w strefie Europe/Warsaw.");
}

/** Form end dates are inclusive; the stored end is the next Warsaw midnight. */
export function dealDateRange(startsAt: string, endsAt: string): {startsAt: number; endsAt: number} {
    const startDay = dealCalendarDay(startsAt);
    const endDay = dealCalendarDay(endsAt);
    if (!startDay || !endDay || endDay < startDay) throw new Error("Nieprawidłowy okres promocji.");
    const nextDay = new Date(`${endDay}T00:00:00.000Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const nextEndDay = nextDay.toISOString().slice(0, 10);
    if (!dealCalendarDay(nextEndDay)) throw new Error("Nieprawidłowy koniec promocji.");
    return {startsAt: warsawMidnight(startDay), endsAt: warsawMidnight(nextEndDay)};
}
