// Civil-date arithmetic on day numbers (days since 1970-01-01, proleptic
// Gregorian). All backend dates are "YYYY-MM-DD" strings converted through
// these helpers; no Date objects, so results do not depend on the time zone.

/** Integer division truncating toward zero (like Rust's `/` on integers). */
const truncDiv = (a: number, b: number): number => Math.trunc(a / b);

/** Day number of a civil date (Howard Hinnant's days_from_civil). */
export function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = truncDiv(y >= 0 ? y : y - 399, 400);
  const yearOfEra = y - era * 400;
  const shiftedMonth = (month + 9) % 12;
  const dayOfYear = truncDiv(153 * shiftedMonth + 2, 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + truncDiv(yearOfEra, 4) - truncDiv(yearOfEra, 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

/** Civil date `[year, month, day]` of a day number (civil_from_days). */
export function civilFromDays(n: number): [number, number, number] {
  const z = n + 719468;
  const era = truncDiv(z >= 0 ? z : z - 146096, 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = truncDiv(
    dayOfEra - truncDiv(dayOfEra, 1460) + truncDiv(dayOfEra, 36524) - truncDiv(dayOfEra, 146096),
    365,
  );
  const y = yearOfEra + era * 400;
  const dayOfYear = dayOfEra - (365 * yearOfEra + truncDiv(yearOfEra, 4) - truncDiv(yearOfEra, 100));
  const mp = truncDiv(5 * dayOfYear + 2, 153);
  const day = dayOfYear - truncDiv(153 * mp + 2, 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [month <= 2 ? y + 1 : y, month, day];
}

/**
 * Day number of "Y-M-D" (year may be negative; month 1..12, day 1..31).
 * Day-of-month overflow is not rejected: "2026-02-31" rolls into March.
 */
export function parseDay(s: string): number | null {
  const m = /^(-?\d+)-(\d+)-(\d+)$/.exec(s);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return month < 1 || month > 12 || day < 1 || day > 31 ? null : daysFromCivil(year, month, day);
}

/** Left-pads with zeros (`String(v).padStart(width, "0")`). */
export const pad = (v: number | string, width = 2): string => String(v).padStart(width, "0");

/** "YYYY-MM-DD" of a day number. */
export function formatDay(n: number): string {
  const [y, m, d] = civilFromDays(n);
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/** ISO weekday of a day number: 1 = Monday … 7 = Sunday. */
export const isoWeekday = (n: number): number => ((((n + 3) % 7) + 7) % 7) + 1;

/** Key of the ISO week containing day `n`: "w" + the date of its Monday. */
export const weekKey = (n: number): string => `w${formatDay(n - (isoWeekday(n) - 1))}`;

/** Today's date in the browser's local time zone, "YYYY-MM-DD". */
export function todayLocal(): string {
  const now = new Date();
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
