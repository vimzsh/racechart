import { RaceError, term } from "./errors.js";
import type { Granularity } from "./types.js";

const MONTHS = [
  "jan", "feb", "mar", "apr", "may", "jun",
  "jul", "aug", "sep", "oct", "nov", "dec",
];
const MONTH_FULL: Record<string, number> = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
};

const MS_PER_DAY = 86400000;
export function epochDays(y: number, m = 0, d = 1): number {
  return Math.round(Date.UTC(y, m, d) / MS_PER_DAY);
}

/**
 * Parse a date string to epoch days. Accepts:
 *   2024 | 2024-08 | 2024-08-07 | Aug 2024 | August 2024 | Sept 2024 | Q3 2024 | 2024-Q3
 * Throws RaceError with the fix for anything else.
 */
export function parseDate(raw: string): number {
  const s = raw.trim();
  if (s === "") throw new RaceError(`empty date value`, "Every row needs a date (e.g. 2024, 2024-08, 2024-08-07).");

  let m = /^(-?\d{4})$/.exec(s);
  if (m) return epochDays(Number(m[1]), 0, 1);

  m = /^(-?\d{4})[-/](\d{1,2})$/.exec(s);
  if (m) {
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) throw dateErr(s);
    return epochDays(Number(m[1]), mo - 1, 1);
  }

  m = /^(-?\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12) throw dateErr(s);
    const t = epochDays(y, mo - 1, d);
    // round-trip check rejects impossible dates like 2024-02-31 or 2024-13-01
    const back = new Date(t * MS_PER_DAY);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw dateErr(s);
    return t;
  }

  m = /^(-?\d{4})-?Q([1-4])$/i.exec(s);
  if (m) return epochDays(Number(m[1]), (Number(m[2]) - 1) * 3, 1);

  // the month's name, with the period an abbreviation often carries ("Sept. 2024"), a space or a dash, the year
  m = /^([A-Za-z]{3,})\.?[- ](-?\d{4})$/.exec(s);
  if (m) {
    const mo = monthIndex(m[1]!);
    if (mo === -1) throw dateErr(s);
    return epochDays(Number(m[2]!), mo, 1);
  }

  m = /^Q([1-4])[- ](-?\d{4})$/i.exec(s);
  if (m) return epochDays(Number(m[2]), (Number(m[1]) - 1) * 3, 1);

  throw dateErr(s);
}

/**
 * Only exact month names count: the 3-letter abbreviations (jan … dec, any
 * case), "sept", and the full names. "Janet"/"Marching" are not months. The
 * name may end with a period, as an abbreviation is often written.
 */
function monthIndex(name: string): number {
  const k = name.toLowerCase();
  // own property only: "constructor" is in every object, and no month
  if (Object.hasOwn(MONTH_FULL, k)) return MONTH_FULL[k] ?? -1;
  if (k === "sept") return 8;
  return MONTHS.indexOf(k);
}

/** Whether parseDate() accepts `s`. */
export function isDate(s: string): boolean {
  try {
    parseDate(s);
    return true;
  } catch {
    return false;
  }
}

function dateErr(s: string): RaceError {
  return new RaceError(
    `unrecognized date '${term(s)}'`,
    "Use YYYY, YYYY-MM, YYYY-MM-DD, 'Aug 2024', 'August 2024', or 'Q3 2024'.",
  );
}

/** Infer granularity from sorted distinct times (epoch days). */
export function inferGranularity(times: number[]): Granularity {
  if (times.length < 2) return "static";
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const g = times[i]! - times[i - 1]!;
    if (g > 0) gaps.push(g);
  }
  if (gaps.length === 0) return "static";
  let minGap = gaps[0]!;
  for (const g of gaps) if (g < minGap) minGap = g;
  if (minGap >= 360) return "year";
  if (minGap >= 80) return "quarter";
  if (minGap >= 24) return "month";
  return "day";
}

const MON_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fromEpochDays(t: number): { y: number; m: number; d: number } {
  const dt = new Date(t * MS_PER_DAY);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth(), d: dt.getUTCDate() };
}

/** Human label for a point in time, styled by granularity. */
export function dateLabel(t: number, g: Granularity): string {
  const { y, m, d } = fromEpochDays(t);
  switch (g) {
    case "year":
      return String(y);
    case "quarter":
      return `Q${Math.floor(m / 3) + 1} ${y}`;
    case "month":
      return `${MON_ABBR[m] ?? ""} ${y}`;
    case "day":
      return `${MON_ABBR[m] ?? ""} ${d}, ${y}`;
    default:
      return "";
  }
}

export function counterLabel(stepIndex: number, totalSteps: number, g: Granularity): string {
  if (g === "static") return "";
  const unit = g === "year" ? "Year" : g === "month" ? "Month" : g === "quarter" ? "Quarter" : "Day";
  return `${unit} ${Math.min(stepIndex + 1, totalSteps)}/${totalSteps}`;
}
