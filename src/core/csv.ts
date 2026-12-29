import { RaceError } from "./errors.js";
import { isDate } from "./dates.js";

/**
 * Minimal RFC-4180-ish CSV parser: quotes, escaped quotes, CRLF.
 * `delimiter` is a single character that splits fields outside quotes; inside
 * quotes it is a literal character. A record given in `lines` receives, for every
 * row returned, the 1-based line of the file that row starts on — a quoted field may
 * span lines, and blank lines are not returned but do count.
 */
export function parseCSV(text: string, delimiter: string = ",", lines?: number[]): string[][] {
  const rows: string[][] = [];
  const starts: number[] = []; // the line each record starts on
  let line = 1; // the line being read
  let start = 1; // the line the record being built started on
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const s = text.replace(/^\uFEFF/, "");
  while (i < s.length) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      if (c === "\n") line++; // a quoted field may span lines
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === delimiter) {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\r") {
      i++;
      continue;
    }
    if (c === "\n") {
      row.push(field);
      rows.push(row);
      starts.push(start);
      row = [];
      field = "";
      line++;
      start = line;
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
    starts.push(start);
  }
  if (inQuotes) throw new RaceError(`CSV has an unclosed quote`, "Check quoting around field " + (row.length + 1));
  const table: string[][] = [];
  for (const [k, r] of rows.entries()) {
    if (r.length === 1 && (r[0] ?? "").trim() === "") continue; // a blank line
    table.push(r);
    lines?.push(starts[k]!);
  }
  return table;
}

/**
 * Excel's optional first line, "sep=;", "sep=\t" or "sep=,": the delimiter a file declares for
 * itself. It has to be the first non-blank line and to be nothing but "sep=" and one of those
 * three delimiters — in any case, and trailing spaces are tolerated. Anything else ("sep=x") is
 * no declaration, and the line is ordinary data. Returns the delimiter and the file without the
 * line, or null.
 */
export function declaredDelimiter(text: string): { delimiter: string; body: string } | null {
  const m = /^\uFEFF?(?:[ \t]*\r?\n)*sep=([,;\t])[ \t]*(?:\r?\n|$)/i.exec(text);
  return m === null ? null : { delimiter: m[1]!, body: text.slice(m[0].length) };
}

/** How many lines of a file are looked at to tell its delimiter apart. */
const SNIFF_LINES = 200;

/**
 * The first `lines` lines of the file. A line break that falls inside a quoted field is no cut:
 * the field stays whole, even if that takes more lines.
 */
function headOf(text: string, lines: number): string {
  let start = 0;
  let quotes = 0;
  let taken = 0;
  while (taken < lines || quotes % 2 === 1) {
    const end = text.indexOf("\n", start);
    if (end === -1) return text;
    for (let i = start; i < end; i++) if (text.charCodeAt(i) === 34) quotes++;
    start = end + 1;
    taken++;
  }
  return text.slice(0, start);
}

/** How one delimiter reads the head of a file. */
interface TableFit {
  delimiter: string;
  /** data cells outside the first column that are numbers */
  numeric: number;
  /** share of the data rows with exactly the header's number of fields */
  exact: number;
  /** share of the data rows with at least the header's number of fields */
  superset: number;
  /** share of the data rows whose first cell is a date */
  dated: number;
}

/**
 * Whether `a` reads the file better than `b`: more rows matching the header, then more rows at
 * least as long as it. A tie is decided by the rows that start with a date — the first column is
 * the date column, and under a wrong delimiter the first cell holds half a row. That keeps a tie
 * in a comma file on the comma reading and resolves one in a ";" or tab file to that reading.
 */
function readsBetter(a: TableFit, b: TableFit): boolean {
  if (a.exact !== b.exact) return a.exact > b.exact;
  if (a.superset !== b.superset) return a.superset > b.superset;
  return a.dated > b.dated;
}

/** From how many numbers on a split reads as a table of values. One is no evidence: a wrong split
 *  cuts a number off something else ("10;20", read with ";", yields "20"). */
const NUMERIC_EVIDENCE = 2;

/**
 * The delimiter under which the file reads as a table of values. The head of the file is parsed
 * with each candidate (";", tab, ",") and three things are measured: how many data cells outside
 * the first column are numbers, and what share of the data rows has exactly — or at least — the
 * header's number of fields. Counting separators in the header alone is not enough: a header cell
 * may hold more of another separator than the file has delimiters, and a consistent split may be
 * one that holds no number at all. Excel leaves commas unquoted in a ";" file, so a header cell
 * with a comma and a column of decimal commas can make both readings consistent: the rows that
 * start with a date tell them apart.
 *
 * A candidate needs a header of two fields or more and at least one row as long as the header.
 * Where some split holds numbers, only those compete: rows that match the header win, then rows
 * that are at least as long, then rows that start with a date. An equality is a tie, and a tie —
 * like a file without a usable candidate — is null: the caller keeps its own default.
 */
export function sniffDelimiter(text: string): string | null {
  const head = headOf(text, SNIFF_LINES);
  let fits: TableFit[] = [];
  for (const delimiter of [";", "\t", ","]) {
    let table: string[][];
    try {
      table = parseCSV(head, delimiter);
    } catch {
      continue; // an unclosed quote fails every candidate alike; the real parse reports it
    }
    const fields = table[0]?.length ?? 0;
    const data = table.slice(1);
    if (fields < 2 || data.length === 0) continue;
    let exact = 0;
    let superset = 0;
    let numeric = 0;
    let dated = 0;
    for (const r of data) {
      if (r.length >= fields) superset++;
      if (r.length === fields) exact++;
      if (isDate(r[0] ?? "")) dated++;
      for (let c = 1; c < r.length; c++) if (parseNumber(r[c]!) !== null) numeric++;
    }
    // not one row is as long as the header: whatever this is, it is no table under this delimiter
    if (superset === 0) continue;
    fits.push({ delimiter, numeric, exact: exact / data.length, superset: superset / data.length, dated: dated / data.length });
  }
  if (fits.some((f) => f.numeric >= NUMERIC_EVIDENCE)) fits = fits.filter((f) => f.numeric >= NUMERIC_EVIDENCE);
  let best: TableFit | undefined;
  let tie = false;
  for (const f of fits) {
    if (best === undefined || readsBetter(f, best)) {
      best = f;
      tie = false;
    } else if (!readsBetter(best, f)) {
      tie = true;
    }
  }
  return tie ? null : (best?.delimiter ?? null);
}

/** Around a number these carry no meaning: currency signs, %, _, and whitespace — including the
 *  no-break spaces (U+00A0, U+202F) spreadsheets put between thousands groups. */
const NOISE = /[$€£%_\s\u00A0\u202F]/g;

/** A number with a sign and only digits, dots and commas — the only input that needs notation rules. */
const SEPARATED = /^([+-]?)(\d[\d.,]*)$/;

/** "1e5", "1,234.5e3" — and the malformed "1,5e3": a number-like token with an exponent. */
const HAS_EXPONENT = /^[+-]?\d[\d.,]*[eE][+-]?\d+$/;

/** A mantissa with commas: sign, an integer part, a fraction may follow. */
const GROUPED_MANTISSA = /^([+-]?)(\d[\d,]*)(?:\.\d+)?$/;

/** US thousands groups: "1,234", "1,234,567" — at most three digits in front of every comma. */
const US_GROUPS = /^\d{1,3}(?:,\d{3})*$/;

/** "1,234,567": what a comma-thousands convention writes — and what a comma-decimal
 *  convention writes for 1234.567. */
const COMMA_GROUPED = /^\d{1,3}(?:,\d{3})+$/;

/** The only thing a thousands comma can follow: 1–3 digits, no leading zero. */
const LEADING_GROUP = /^[1-9]\d{0,2}$/;

/** "12,34,567" / "140,00,00,000": Indian grouping — a leading group of up to three digits, then
 *  two-digit groups, then three digits. The commas are thousands separators for sure. (US grouping
 *  has three-digit groups only and was matched before this.) */
const INDIAN_GROUPS = /^\d{1,3}(?:,\d{2})+,\d{3}$/;

/** "1.234" / "1.234.567": what a dot-thousands convention writes — and what a dot-decimal
 *  convention writes for 1.234. */
const DOT_GROUPS = /^[1-9]\d{0,2}(?:\.\d{3})+$/;

/** Thousands dots in front of a decimal comma: "1.234", "1.234.567". */
const DOT_THOUSANDS = /^\d+(?:\.\d{3})+$/;

/**
 * What may stand in front of an exponent. Without a comma it is any decimal number ("12345e3",
 * "6.022e23"). With commas they have to be thousands groups, US ("1,234.5e3") or Indian
 * ("12,34,567e3"): "1,5e3" or "2.8917,1e3" is no number in any notation.
 */
function isMantissa(m: string): boolean {
  if (!m.includes(",")) return true;
  const int = GROUPED_MANTISSA.exec(m)?.[2];
  return int !== undefined && (US_GROUPS.test(int) || INDIAN_GROUPS.test(int));
}

function toNumber(s: string): number | null {
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/** What the separators of one cell prove about the notation of the file it is in. */
export type SeparatorEvidence = "comma" | "dot" | null;

/**
 * One numeric cell, read once.
 *  - `evidence`: what its separators say about the file. "comma": an unambiguous decimal comma
 *    ("1234,56", "1.234,56") or a comma no thousands convention writes ("0,345", "1234,567").
 *    "dot": an unambiguous decimal point ("1,234.56", "0.5"), Indian grouping, scientific
 *    notation. Null: no separator at all, or a bare "1,234" / "1.234" that fits either convention.
 *  - `ambiguous`: that bare form, with its two halves and its sign as written, for the fix-it hint.
 *  - `value`: the per-cell rule — a bare "1,234" is thousands, a bare "1.234" a decimal.
 *  - `valueCommaDecimal`: the same cell once the file is known to use comma decimals; it differs
 *    from `value` for `ambiguous` cells only.
 *  Both values are null when the cell is not a number in any notation.
 */
export interface Numeral {
  evidence: SeparatorEvidence;
  ambiguous: { separator: "comma" | "dot"; sign: string; int: string; group: string } | null;
  value: number | null;
  valueCommaDecimal: number | null;
}

/** A reading that is the same in every file. */
function keep(n: Numeral, value: number | null, evidence: SeparatorEvidence): void {
  if (value !== null) n.evidence = evidence;
  n.value = n.valueCommaDecimal = value;
}

/** A bare "12,345" / "1.234" that fits either convention. `value` is the per-cell reading; once the
 *  file is known to use comma decimals the separator in front of `group` flips to the other one. */
function bare(n: Numeral, sign: string, separator: "comma" | "dot", int: string, group: string, value: number | null): void {
  n.ambiguous = { separator, sign, int, group };
  n.value = value;
  n.valueCommaDecimal = separator === "comma" ? toNumber(`${sign}${int}.${group}`) : toNumber(`${sign}${int}${group}`);
}

/**
 * Reads `raw` into the four numeral fields of `out` (they are overwritten) and returns `out`.
 * readNumber() allocates a fresh numeral; a loader that reads millions of cells uses this to write
 * the reading straight into the one object it keeps per cell.
 */
export function readNumberInto<T extends object>(out: T, raw: string): T & Numeral {
  const n = out as T & Numeral;
  n.evidence = null;
  n.ambiguous = null;
  n.value = null;
  n.valueCommaDecimal = null;
  if (raw == null) return n;
  const s = raw.replace(NOISE, "");
  if (s === "") return n;
  const m = SEPARATED.exec(s);
  if (!m) {
    // not a plain decimal literal: scientific notation, or whatever Number() makes of ".5", "0x10", "oops".
    // A comma in front of an exponent has to be a thousands group: "1,234.5e3" is a number,
    // "1,5e3" or "2.8917,1e3" is not one in any notation.
    if (HAS_EXPONENT.test(s)) {
      const e = s.search(/[eE]/);
      keep(n, isMantissa(s.slice(0, e)) ? toNumber(s.replace(/,/g, "")) : null, "dot");
    } else {
      keep(n, toNumber(s), null);
    }
    return n;
  }
  const written = m[1] ?? ""; // "", "-" or "+" as written — the hint repeats it
  const sign = written === "-" ? "-" : ""; // what Number() understands
  const d = m[2]!;
  const lastDot = d.lastIndexOf(".");
  const lastComma = d.lastIndexOf(",");
  if (lastComma > lastDot) {
    const int = d.slice(0, lastComma);
    const frac = d.slice(lastComma + 1);
    if (lastDot !== -1) {
      // thousands dots in front of a decimal comma. They must be 3-digit groups, which also rules
      // out a stray comma: "12.34,5" and "1,234.567,89" are no number in any notation.
      if (DOT_THOUSANDS.test(int)) keep(n, toNumber(sign + int.replace(/\./g, "") + "." + frac), "comma");
    } else if (int.includes(",")) {
      // several commas: bare "1,234,567" (thousands or decimals — the file decides), or Indian grouping
      if (COMMA_GROUPED.test(d)) {
        const digits = int.replace(/,/g, "");
        bare(n, written, "comma", digits, frac, toNumber(sign + digits + frac));
      } else if (INDIAN_GROUPS.test(d)) {
        keep(n, toNumber(sign + d.replace(/,/g, "")), "dot");
      }
    } else if (LEADING_GROUP.test(int) && frac.length === 3) {
      // bare "12,345": thousands or decimals — the file decides
      bare(n, written, "comma", int, frac, toNumber(sign + int + frac));
    } else {
      // a decimal comma: "1234,56", "0,5", "3,1416" — or a comma where no thousands convention
      // puts one, after a leading zero or four integer digits ("0,345", "1234,567").
      // A trailing "1," is a typo, not evidence: it keeps its value but does not vote.
      keep(n, toNumber(sign + int + "." + frac), frac === "" ? null : "comma");
    }
  } else if (lastComma !== -1) {
    // the dot comes last, so it is a decimal point and every comma a thousands separator:
    // "1,234.56", "12,34.5"
    keep(n, toNumber(sign + d.replace(/,/g, "")), "dot");
  } else if (lastDot === -1) {
    keep(n, toNumber(sign + d), null); // "1234": no separator, nothing to prove
  } else if (DOT_GROUPS.test(d)) {
    // bare "1.234" / "1.234.567": a decimal or thousands — the file decides
    bare(n, written, "dot", d.slice(0, lastDot).replace(/\./g, ""), d.slice(lastDot + 1), toNumber(sign + d));
  } else {
    // "0.5", "12.34", "0.123", "1234.567": a dot that is a decimal point in any convention
    // (a trailing "1." is a typo and does not vote)
    keep(n, toNumber(sign + d), lastDot === d.length - 1 ? null : "dot");
  }
  return n;
}

export function readNumber(raw: string): Numeral {
  return readNumberInto({}, raw);
}

/**
 * "01,234": read as 1.234, a decimal comma — but it may just as well be a zero-padded "1,234".
 * The loader counts such cells when it reports a file as comma-decimal.
 */
export function isZeroPaddedGroup(raw: string): boolean {
  return /^[+-]?0\d+,\d{3}$/.test(raw.replace(NOISE, ""));
}

/**
 * Parse one numeric cell. Both notations are understood, the last separator decides:
 *   dot decimal    1,234.56   1,234   $5.5   50%   1,234.5e3
 *   comma decimal  1.234,56   1.234.567,89   1234,56   0,5   0,345
 * A trailing comma is a decimal comma unless it is a plain thousands comma followed by
 * exactly three digits (1,234 — also 12,34,567). A bare "1,234" / "1.234" fits either
 * convention: read per cell here, or pass `{ commaDecimal: true }` once the file is known to
 * use comma decimals (see readNumber). Returns null when the cell is not a number.
 */
export function parseNumber(raw: string, opts: { commaDecimal?: boolean } = {}): number | null {
  const n = readNumber(raw);
  return opts.commaDecimal === true ? n.valueCommaDecimal : n.value;
}
