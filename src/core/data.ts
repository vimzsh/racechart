import { readFileSync, existsSync } from "node:fs";
import { extname, resolve } from "node:path";
import { declaredDelimiter, isZeroPaddedGroup, parseCSV, readNumberInto, sniffDelimiter, type Numeral } from "./csv.js";
import { parseDate, inferGranularity, isDate } from "./dates.js";
import { RaceError, term } from "./errors.js";
import type { Dataset, SeriesPoints } from "./types.js";

export interface ValidationReport {
  seriesCount: number;
  rowCount: number;
  tStartLabel: string;
  tEndLabel: string;
  granularity: string;
  staticMode: boolean;
  warnings: string[];
  errors: string[];
}

/** Header names accepted for the name column of a long-format file (`name` wins if several are present). */
const NAME_ALIASES = ["name", "series", "category", "entity", "country", "item"];
/** Header names accepted for the optional date column. */
export const DATE_ALIASES = ["date", "year", "time", "month"];
/** Every header the loader gives a meaning to; a long-format file with any other column is suspect. */
const KNOWN_COLUMNS = new Set<string>([...NAME_ALIASES, ...DATE_ALIASES, "value"]);
// No per-series hints are read from the data file: a "color" (or any other extra)
// column is ignored, so colors always come from the selected theme or config.

/** Bare cells whose reading a comma-decimal file changes: how many, and the first one as the example. */
interface Reread {
  n: number;
  first: ValueCell | null;
}

/** "2 values like '12,345' were read as decimals ('12,345' → 12.345)" */
function reread(what: "decimals" | "thousands", r: Reread): string {
  const raw = term(r.first!.raw);
  return `${r.n} value${r.n === 1 ? "" : "s"} like '${raw}' ${r.n === 1 ? "was" : "were"} read as ${what} ('${raw}' → ${r.first!.valueCommaDecimal})`;
}

/**
 * The warning for a file read with comma decimals: what decided it, and what the decision changed.
 * A decision by cells names the first of them and how many more there are; when only the ";"
 * delimiter says so, the warning says that instead.
 */
function commaDecimalsWarning(byDelimiter: boolean, commaCells: number, firstComma: ValueCell | null, decimals: Reread, thousands: Reread): string {
  const decided =
    firstComma === null
      ? "the ';' delimiter suggests comma decimals"
      : `decided by ${byDelimiter ? "the ';' delimiter and by " : ""}'${term(firstComma.raw)}' at row ${firstComma.row}, series '${term(firstComma.name)}'` +
        (commaCells > 1 ? ` and ${commaCells - 1} more value${commaCells > 2 ? "s" : ""}` : "");
  const changed: string[] = [];
  if (decimals.n > 0) changed.push(reread("decimals", decimals));
  if (thousands.n > 0) changed.push(reread("thousands", thousands));
  const example = (decimals.first ?? thousands.first)!;
  return `this file uses comma decimals (${decided}): ${changed.join(", and ")} — write '${term(example.raw)}${decimals.n > 0 ? ".00" : ",00"}' for ${decimals.n > 0 ? "thousands" : "decimals"}`;
}

/** A row in which no cell holds anything but whitespace. */
function isBlank(r: string[]): boolean {
  return r.every((c) => c.trim() === "");
}

/**
 * One value cell of a CSV: what readNumber saw in the cell, and where the cell sits in the file.
 * Once the file's notation is decided, loadDataset sets its value, and the same object is the row
 * the dataset is built from — one object per cell.
 */
interface ValueCell extends Numeral {
  /** the cell as written */
  raw: string;
  /** 1-based file row */
  row: number;
  /** the series the value belongs to */
  name: string;
  date?: string;
}

export const NEGATIVE_VALUES = "negative values found — bar chart races expect non-negative values; negatives render as zero-width bars";

/**
 * Load a dataset from CSV (long or wide) or JSON (long), with strict,
 * agent-friendly errors. Long CSV = a `value` column + a name column (`name` or an
 * alias); wide CSV = first column is the date, every other column is a series.
 * `inline` holds the rows of a JSON file that is not on disk; `path` names it.
 */
export function loadDataset(path: string, inline?: readonly unknown[]): { dataset: Dataset; report: ValidationReport } {
  const abs = resolve(path);
  if (!inline && !existsSync(abs)) {
    throw new RaceError(`file not found: ${abs}`, "Pass a path to a CSV or JSON file, or run `racechart new <dir>` to scaffold one.");
  }
  const text = inline ? "" : readFileSync(abs, "utf8");
  const ext = extname(abs).toLowerCase();
  const warnings: string[] = [];
  const errors: string[] = [];

  // srcRow / srcKey: where a JSON row and its date came from (CSV rows are reported by row and series)
  // value is null until a CSV cell is settled (second pass below)
  let rows: { date?: string; name?: string; value?: number | null; srcRow?: number; srcKey?: string }[] = [];

  if (inline || ext === ".json") {
    const parsed = inline ?? JSON.parse(text);
    if (!Array.isArray(parsed)) {
      throw new RaceError("JSON dataset must be an array of {date, name, value} objects", 'Example: [{"date":"2024-01","name":"Google","value":81.5}]');
    }
    for (const [i, item] of parsed.entries()) {
      const missing = ["name", "value"].filter((k) => item?.[k] == null);
      if (missing.length > 0) {
        throw new RaceError(`JSON row ${i + 1} is missing ${missing.join("/")}`, JSON.stringify(item).slice(0, 120));
      }
      // A number, or a string that reads as one — nothing else. Number() alone takes "" and false
      // for 0, true for 1 and [5] for 5: each became a bar, without a word.
      const raw = item.value;
      const v = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
      if (!Number.isFinite(v)) {
        errors.push(`JSON row ${i + 1}: value ${JSON.stringify(item.value)} is not a number — row skipped`);
        continue;
      }
      // `date` is optional: a file where no row has one is a static chart, like dateless CSV.
      // The aliases a CSV header may use for the date (year, time, month) are accepted here too.
      const dateKey = DATE_ALIASES.find((k) => item?.[k] != null);
      rows.push({
        date: dateKey === undefined ? undefined : String(item[dateKey]),
        name: String(item.name),
        value: v,
        srcRow: i + 1,
        srcKey: dateKey,
      });
    }
  } else {
    // .tsv is tab-separated and everything else comma-separated — unless the file says
    // otherwise: in Excel's first line ("sep=;"), which settles it, or in how its rows read.
    const declared = declaredDelimiter(text);
    const expected = ext === ".tsv" ? "\t" : ",";
    const delimiter = declared ? declared.delimiter : (sniffDelimiter(text) ?? expected);
    if (delimiter !== expected && declared === null) warnings.push(`detected '${delimiter === "\t" ? "tab" : delimiter}' delimiter`);
    // rows are reported by the line of the file they start on: blank lines count, a line that
    // declared the delimiter (and whatever preceded it) shifts them
    const lines: number[] = [];
    const table = parseCSV(declared?.body ?? text, delimiter, lines);
    const lineOffset = declared === null ? 0 : text.slice(0, text.length - declared.body.length).split("\n").length - 1;
    if (table.length < 2) {
      throw new RaceError("CSV needs a header row and at least one data row", "Long format: date,name,value — wide format: date,Google,Microsoft,...");
    }
    const header = table[0]!.map((h) => h.trim().toLowerCase());
    // long format = a `value` column next to a name column (`name` or one of its aliases)
    const valueCol = header.indexOf("value");
    const nameCol = NAME_ALIASES.map((a) => header.indexOf(a)).find((col) => col !== -1) ?? -1;
    if (valueCol !== -1 && nameCol === -1) {
      // `value` is reserved for long format, so this is most likely a long file whose
      // name column is called something else — say which column looks like the one
      const culprit = table[0]!.map((h) => h.trim()).find((h) => h !== "" && !KNOWN_COLUMNS.has(h.toLowerCase()));
      const nameHint = `expected 'name' (aliases: ${NAME_ALIASES.slice(1).join(", ")})`;
      throw new RaceError(
        culprit !== undefined
          ? `looks like long format, but the name column is '${term(culprit)}' — ${nameHint}`
          : `looks like long format, but no name column was found — ${nameHint}`,
        `Found header: ${term(table[0]!.join(", "))} — rename that column to 'name' or an alias. A column called 'value' always means long format, so a wide CSV cannot have a series named 'value'.`,
      );
    }
    // wide format: first column = date, other columns = series. Each series keeps its real
    // column index: a column with an empty header is skipped without shifting the columns after it.
    const seriesCols =
      valueCol === -1
        ? table[0]!.map((h, col) => ({ name: h.trim(), col })).filter((s) => s.col > 0 && s.name !== "")
        : [];
    if (valueCol === -1 && seriesCols.length === 0) {
      throw new RaceError("wide-format CSV has no series columns", "Header should look like: date,Google,Microsoft,Apple");
    }

    // ---- pass 1: every value cell is read once, into the file's row order; together the cells
    // say which notation the file uses. An unambiguous decimal comma is evidence for comma decimals
    // ("1234,56", "1.234,56", "0,345"), and so is a ";" delimiter: Excel only writes those in
    // comma-decimal locales. An unambiguous decimal point is evidence the other way ("1,234.56",
    // "0.5", Indian "12,34,567", "1e5"). Bare "12,345" / "1.234" cells fit either convention and
    // carry no evidence.
    const cells: (ValueCell | { error: string })[] = [];
    let commaCells = 0; // unambiguous decimal commas
    let firstComma: ValueCell | null = null; // the first of them, for the warning
    let dotEvidence = false;
    // bare cells whose reading a comma-decimal file would change: "12,345" (and zero-padded "01,234")
    // become decimals, "1.234" becomes thousands
    const decimals: Reread = { n: 0, first: null };
    const thousands: Reread = { n: 0, first: null };
    // Every field is present when a cell is created: a V8 object keeps only the properties of its
    // literal in the object itself, later ones go to a second allocation per cell.
    const read = (cell: ValueCell): void => {
      const c = readNumberInto(cell, cell.raw);
      cells.push(c);
      if (c.evidence === "comma") {
        if (commaCells++ === 0) firstComma = c;
        if (isZeroPaddedGroup(c.raw)) {
          decimals.n++;
          decimals.first ??= c;
        }
      } else if (c.evidence === "dot") {
        dotEvidence = true;
      } else if (c.ambiguous !== null) {
        const r = c.ambiguous.separator === "comma" ? decimals : thousands;
        r.n++;
        r.first ??= c;
      }
    };
    const dataRows = table.slice(1);
    // the file line the i-th data record starts on (the header is line 1)
    const rowOf = (i: number): number => lineOffset + (lines[i + 1] ?? i + 2);
    const columns = table[0]!.length;
    /** A row with more cells than the header has columns, at least one of the extra ones filled. */
    const hasExtraCells = (r: string[]): boolean => r.length > columns && r.slice(columns).some((cell) => (cell ?? "").trim() !== "");
    /**
     * Say it of such rows: what is there has no column to go to. It is how a thousands separator
     * that lost its quotes arrives ("2024,1,234" under "date,a"; "A,1,234" under "name,value"):
     * a is 1, and 234 is gone. Long and wide format lose them the same way.
     */
    const sayExtraCells = (rows: number[]): void => {
      for (const i of rows.slice(0, 5)) {
        const r = dataRows[i]!;
        const shown = r.slice(columns).filter((cell) => (cell ?? "").trim() !== "").map((cell) => term(cell.trim()).slice(0, 40)).join("', '");
        warnings.push(`row ${rowOf(i)}: ${r.length} cells where the header has ${columns} — the extra ones are not used ('${shown}')`);
      }
      if (rows.length > 5) warnings.push(`…and ${rows.length - 5} more rows with more cells than the header`);
    };
    const isLong = valueCol !== -1 && nameCol !== -1;
    let dateCol = -1;
    if (isLong) {
      dateCol = header.findIndex((h) => DATE_ALIASES.includes(h));
      if (dateCol === -1) {
        // No column is named like a date. A column that is nothing known of may be the date under
        // another name — or just an extra column, which is none of the chart's business. What
        // decides is what the column holds in the rows that name a series:
        //   every value a date  → a candidate for the date column;
        //   some dates, some not → a mixed column, an error naming column, row and value;
        //   not one date        → an extra column: ignored, and said so.
        const candidates: { name: string; col: number; dates: Set<number> }[] = [];
        const ignored: { name: string; first: string }[] = [];
        for (const c of table[0]!.map((h, col) => ({ name: h.trim(), col }))) {
          if (c.name === "" || KNOWN_COLUMNS.has(c.name.toLowerCase())) continue;
          const values: { row: number; value: string; date: number | null }[] = [];
          for (const [i, r] of dataRows.entries()) {
            // a row without a series name is never plotted; it is reported for that below
            if ((r[nameCol] ?? "").trim() === "") continue;
            const value = (r[c.col] ?? "").trim();
            if (value === "") continue;
            values.push({ row: rowOf(i), value, date: isDate(value) ? parseDate(value) : null });
          }
          const dates = new Set(values.flatMap((v) => (v.date === null ? [] : [v.date])));
          const bad = values.find((v) => v.date === null);
          if (bad !== undefined && dates.size > 0) {
            throw new RaceError(
              `column '${term(c.name)}' was taken as the date column, but row ${bad.row} ('${term(bad.value)}') is not a recognized date — rename the real date column to 'date', or remove the column`,
            );
          }
          if (dates.size > 0) candidates.push({ name: c.name, col: c.col, dates });
          else if (values.length > 0) ignored.push({ name: c.name, first: values[0]!.value });
        }
        if (candidates.length >= 2) {
          throw new RaceError(
            `cannot tell which column holds the date: ${candidates.map((c) => `'${term(c.name)}'`).join(", ")} — name it 'date'`,
            `Found header: ${term(table[0]!.join(", "))} — rename the date column to 'date' (or year, time, month), or remove unrelated columns`,
          );
        }
        const only = candidates[0];
        if (only) {
          dateCol = only.col;
          warnings.push(
            `using column '${term(only.name)}' as the date column (${only.dates.size} date${only.dates.size === 1 ? "" : "s"}) — rename it to 'date' to confirm`,
          );
        }
        if (ignored.length === 1) {
          warnings.push(`column '${term(ignored[0]!.name)}' is not used: it holds no dates (first value '${term(ignored[0]!.first)}') — rename it to 'date' if it does`);
        } else if (ignored.length > 1) {
          const list = (pick: (c: { name: string; first: string }) => string) => ignored.map((c) => `'${term(pick(c))}'`).join(", ");
          warnings.push(`columns ${list((c) => c.name)} are not used: they hold no dates (first values ${list((c) => c.first)}) — rename one to 'date' if it does`);
        }
      }
      const extra: number[] = []; // rows with more cells than the header, at least one of them filled
      for (const [i, r] of dataRows.entries()) {
        const name = (r[nameCol] ?? "").trim();
        if (isBlank(r)) continue; // nothing in the row at all
        if (hasExtraCells(r)) extra.push(i);
        if (name === "") {
          // the row carries a date or a value, but no series to plot it for
          cells.push({ error: `row ${rowOf(i)}: no series name — row skipped` });
          continue;
        }
        const raw = r[valueCol];
        if (raw == null) {
          // the row names a series but ends before the value column
          cells.push({ error: `row ${rowOf(i)}: '${term(name)}' has no value — row skipped` });
          continue;
        }
        read({
          raw,
          row: rowOf(i),
          name,
          date: r[dateCol]?.trim(),
          evidence: null,
          ambiguous: null,
          value: null,
          valueCommaDecimal: null,
        });
      }
      sayExtraCells(extra);
    } else {
      const noValues: number[] = []; // data records that have a date but not one value cell
      const noDate: number[] = []; // … and the other way round: values, but no date to put them on
      const extra: number[] = []; // … and more cells than the header has columns, at least one of them filled
      for (const [i, r] of dataRows.entries()) {
        if (hasExtraCells(r)) extra.push(i);
        const date = (r[0] ?? "").trim();
        if (date === "") {
          if (seriesCols.some((s) => (r[s.col] ?? "").trim() !== "")) noDate.push(i);
          continue;
        }
        let any = false;
        for (const s of seriesCols) {
          const raw = r[s.col];
          if (raw == null || raw.trim() === "") continue;
          any = true;
          read({ raw, row: rowOf(i), name: s.name, date, evidence: null, ambiguous: null, value: null, valueCommaDecimal: null });
        }
        if (!any) noValues.push(i);
      }
      // Such a row is skipped, and its date is never looked at — say so. A line that lost its
      // separators arrives as one cell, which the cell count shows at a glance.
      for (const i of noValues.slice(0, 5)) {
        const r = dataRows[i]!;
        warnings.push(`row ${rowOf(i)}: '${term((r[0] ?? "").trim())}' has no values (found ${r.length} of ${columns} cells) — row skipped`);
      }
      if (noValues.length > 5) warnings.push(`…and ${noValues.length - 5} more rows with a date but no values — row skipped`);
      // The other way round was the quiet one: values under an empty date have no step to go on, so the row
      // is skipped. A row that is empty all over is only a blank line, and says nothing.
      for (const i of noDate.slice(0, 5)) warnings.push(`row ${rowOf(i)}: has values but no date — row skipped`);
      if (noDate.length > 5) warnings.push(`…and ${noDate.length - 5} more rows with values but no date — row skipped`);
      sayExtraCells(extra);
      // A column with no name has no series to plot its values under. Empty cells under it are nothing.
      for (const c of table[0]!.map((h, col) => ({ col, named: h.trim() !== "" })).filter((x) => x.col > 0 && !x.named)) {
        const i = dataRows.findIndex((r) => (r[c.col] ?? "").trim() !== "");
        if (i !== -1) {
          warnings.push(`column ${c.col + 1} has no name in the header, so its values are not used (first: '${term(dataRows[i]![c.col]!.trim()).slice(0, 40)}' at row ${rowOf(i)}) — give it a name to plot that series`);
        }
      }
    }
    // One odd cell must not flip a file: cells decide only from two upwards, a ";" delimiter on its own.
    const byDelimiter = delimiter === ";";
    const commaDecimal = (byDelimiter || commaCells >= 2) && !dotEvidence;
    if (commaDecimal && decimals.n + thousands.n > 0) {
      warnings.push(commaDecimalsWarning(byDelimiter, commaCells, firstComma, decimals, thousands));
    }

    // ---- pass 2: settle every cell under the file's notation; each becomes a row.
    // "1.234" is a decimal point to an English reader and a thousands separator to a European one.
    // It parses as written (1.234); the first one in a file is flagged. In a comma-decimal file it
    // was read as thousands, and the file-level warning says so.
    let ambiguousSeen = false;
    for (const c of cells) {
      if ("error" in c) {
        errors.push(c.error);
        continue;
      }
      c.value = commaDecimal ? c.valueCommaDecimal : c.value;
      if (c.value == null) {
        errors.push(
          isLong
            ? `row ${c.row}: value '${term(c.raw)}' is not a number — row skipped`
            : `row ${c.row}, series '${term(c.name)}': value '${term(c.raw)}' is not a number`,
        );
        continue;
      }
      const a = c.ambiguous;
      if (!commaDecimal && !ambiguousSeen && a !== null && a.separator === "dot") {
        ambiguousSeen = true;
        warnings.push(
          `value '${term(c.raw)}' (row ${c.row}, series '${term(c.name)}') is ambiguous: decimal point or thousands separator? ` +
            `Parsed as ${c.value}. Write '${a.sign}${a.int},${a.group}' or '${a.sign}${a.int}.${a.group},00' to be explicit.`,
        );
      }
      rows.push(c);
    }
    if (isLong) {
      // a date column that no row fills is a static chart — say so, it is rarely what was meant
      if (dateCol >= 0 && rows.length > 0 && rows.every((r) => r.date == null || r.date === "")) {
        warnings.push(`the '${term(table[0]![dateCol]!.trim())}' column is empty in every row — rendering a static chart`);
      }
    }
  }

  // ---- dates
  const isStatic = rows.length > 0 && rows.every((r) => r.date == null || r.date === "");
  let times: number[] = [];
  const dateMemo = new Map<string, number>();
  if (!isStatic) {
    const seen = new Set<string>();
    for (const r of rows) {
      if (r.date == null || r.date === "") {
        if (r.srcRow !== undefined) {
          throw new RaceError(`JSON row ${r.srcRow} has no date — either every row has a date, or no row does (static chart).`);
        }
        throw new RaceError(`series '${r.name}' has a row without a date`, "Either every row has a date, or no row does (static chart).");
      }
      let t = dateMemo.get(r.date);
      if (t === undefined) {
        try {
          t = parseDate(r.date);
        } catch (e) {
          // a JSON row says which key held the value; a CSV row's message already fits
          if (r.srcRow === undefined || r.srcKey === undefined) throw e;
          throw new RaceError(`JSON row ${r.srcRow}: '${term(r.srcKey)}' value '${term(r.date)}' is not a recognized date`, (e as RaceError).hint);
        }
        dateMemo.set(r.date, t);
      }
      (r as { t?: number }).t = t;
      if (!seen.has(String(t))) {
        seen.add(String(t));
        times.push(t);
      }
    }
    times.sort((a, b) => a - b);
  }

  // group per series, deduping by time regardless of row order
  const byName = new Map<string, { t: number; value: number }[]>();
  const pointByKey = new Map<string, { t: number; value: number }>();
  for (const r of rows) {
    const t = isStatic ? 0 : (r as { t?: number }).t!;
    if (!Number.isFinite(r.value)) continue;
    let arr = byName.get(r.name!);
    if (!arr) byName.set(r.name!, (arr = []));
    const key = r.name! + "@" + t;
    const existing = pointByKey.get(key);
    if (existing) {
      if (warnings.length < 20) warnings.push(`duplicate point for '${term(r.name!)}' at ${term(r.date ?? "")}; keeping the later value`);
      existing.value = r.value as number;
    } else {
      const pt = { t, value: r.value as number };
      pointByKey.set(key, pt);
      arr.push(pt);
    }
  }

  for (const [name, pts] of byName) {
    pts.sort((a, b) => a.t - b.t);
    // detect interior gaps (missing steps between first and last point)
    if (!isStatic && times.length > 2) {
      const first = pts[0]!.t;
      const lastP = pts[pts.length - 1]!.t;
      const own = new Set(pts.map((p) => p.t));
      const interior = times.filter((t) => t > first && t < lastP && !own.has(t));
      if (interior.length > 0 && warnings.length < 20) warnings.push(`'${term(name)}' is missing ${interior.length} step(s) between its first and last point — values will interpolate across`);
    }
  }

  let hasNegative = false;
  for (const pts of byName.values()) {
    for (const p of pts) {
      if (p.value < 0) hasNegative = true;
    }
  }
  if (hasNegative) {
    warnings.push(NEGATIVE_VALUES);
  }

  const series: SeriesPoints[] = [...byName.entries()].map(([name, points]) => ({ name, points }));
  if (series.length === 0) {
    throw new RaceError("no numeric data found", errors.length > 0 ? errors[0] : "Check that value columns contain numbers.");
  }

  const granularity = isStatic ? "static" : inferGranularity(times);
  const tStart = isStatic ? 0 : times[0]!;
  const tEnd = isStatic ? 0 : times[times.length - 1]!;

  if (warnings.length >= 20) {
    warnings.length = 19;
    warnings.push("…and more warnings (cap reached)");
  }

  const report: ValidationReport = {
    seriesCount: series.length,
    rowCount: rows.length,
    tStartLabel: isStatic ? "—" : new Date(tStart * 86400000).toISOString().slice(0, 10),
    tEndLabel: isStatic ? "—" : new Date(tEnd * 86400000).toISOString().slice(0, 10),
    granularity,
    staticMode: isStatic,
    warnings,
    errors,
  };

  return {
    dataset: {
      series,
      tStart,
      tEnd,
      granularity: granularity as Dataset["granularity"],
      staticMode: isStatic,
    },
    report,
  };
}
