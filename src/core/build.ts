import { basename, resolve } from "node:path";
import { NEGATIVE_VALUES, loadDataset } from "./data.js";
import { DEFAULT_THEME, closest } from "./fields.js";
import { buildFrames, type TimelineOptions } from "./timeline.js";
import { loadTheme, defaultTheme } from "./themes.js";
import type { Theme } from "./themes.js";
import { resolveDimensions } from "./config.js";
import { parseDate } from "./dates.js";
import { RaceError, term } from "./errors.js";
import {
  assignColors,
  colorCollisionWarning,
  countUsableColors,
  invisibleColorWarning,
  invalidColorWarning,
  isInvisibleColor,
  isValidColor,
  colorAlpha,
  mixColors,
  contrast,
} from "./colors.js";
import type { ChartType, Dataset, Frame, LayoutFacts, RaceConfig, RaceData, SeriesMeta } from "./types.js";

export interface BuildResult {
  data: RaceData;
  dataFilePath: string;
}

export interface BuildOptions extends Pick<TimelineOptions, "tableAt" | "imageAt"> {
  /** the data itself, as the rows of a JSON file; `dataPath` then only names it */
  rows?: readonly unknown[];
  /** what to draw (default: bars; "table" draws the two-moment comparison) */
  chart?: ChartType;
}

/**
 * Full pipeline: dataset -> config+theme -> pre-baked frames -> RaceData.
 * Shared by build / image / video.
 */
export async function buildRace(dataPath: string, cfg: RaceConfig, options: BuildOptions = {}): Promise<BuildResult> {
  const { rows, chart, ...snapshot } = options;
  const { dataset, report } = loadDataset(dataPath, rows);
  const theme = loadTheme(cfg.theme ?? DEFAULT_THEME);
  const { width, height } = resolveDimensions(cfg);
  const file = resolve(dataPath);

  // ---- colors: config override > theme palette, collision-free (see colors.ts).
  // The data file carries no colors: a "color" column is ignored by the loader.
  const colorWarnings: string[] = [];
  // a dateColor too close to the background is dropped in favour of the accent/text color
  const dateColor = theme.dateColor && contrast(mixColors(theme.colors.bg, theme.dateColor, colorAlpha(theme.dateColor) ?? 1), theme.colors.bg) < 2 ? undefined : theme.dateColor;
  if (dateColor !== theme.dateColor) colorWarnings.push(`dateColor '${theme.dateColor}' of theme '${theme.name}' cannot be read on its background: the ${theme.accent ? "accent" : "text color"} is used`);
  const palette = usablePalette(cfg, theme, colorWarnings);
  const overrides = seriesOverrides(dataset, cfg, colorWarnings);
  // leaderAccent themes paint the leader in `accent`: keep the accent out of the
  // palette so the leader is the only accent-colored bar
  const accent = theme.leaderAccent === true && theme.accent && countUsableColors(palette) > 1 ? theme.accent : undefined;
  const exclude = accent ? [accent] : [];
  const names = dataset.series.map((s) => s.name);
  const highlighted = highlightedSeries(cfg.highlight, names, colorWarnings);
  if (highlighted.size > 0) {
    const neutral = mixColors(theme.colors.muted, theme.colors.bg, 0.5);
    // a color from the config wins over the highlight
    for (const name of names) {
      const chosen = own(cfg.colors, name);
      if (chosen === undefined || !isValidColor(chosen)) overrides.set(name, highlighted.has(name) ? (theme.accent ?? palette[0]!) : neutral);
    }
  }
  const assigned = assignColors(names, palette, overrides, { exclude });
  const colored = names.map((name) => ({ name, color: assigned.get(name)!, override: overrides.get(name) !== undefined }));
  // bars in one neutral color are the point of a highlight, not a collision
  const keyed = highlighted.size === 0 ? colored : [];
  const collision = colorCollisionWarning(keyed, countUsableColors(palette, exclude));
  if (collision) colorWarnings.push(collision);
  const colorOf = (name: string): string => assigned.get(name) ?? defaultTheme.palette[0]!;
  // `transparent` is valid CSS — and a bar in it is no bar at all
  for (const s of dataset.series) {
    const color = colorOf(s.name);
    if (isInvisibleColor(color)) colorWarnings.push(invisibleColorWarning(color, s.name));
  }

  const series: SeriesMeta[] = dataset.series.map((s) => ({
    name: s.name,
    color: colorOf(s.name),
    ...(highlighted.has(s.name) ? { highlight: true } : {}),
  }));

  // ---- title defaults from filename
  const stem = basename(file).replace(/\.(csv|json|tsv)$/i, "");
  const humanized = stem
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();

  const cfgFps = Math.max(1, Math.min(120, cfg.fps ?? 30));
  let cfgDuration = dataset.staticMode ? 0 : Math.max(1, cfg.duration ?? 30);
  // keep duration within the timeline's hard frame cap
  const maxDuration = Math.floor((19999 / cfgFps) * 100) / 100;
  let durationClamped = false;
  if (cfgDuration > maxDuration) {
    cfgDuration = maxDuration;
    durationClamped = true;
  }

  const topN = Math.max(1, Math.min(30, cfg.top ?? Math.min(6, Math.max(3, dataset.series.length))));

  const { frames, annotations, steps, warnings: timelineWarnings } = buildFrames(dataset, {
    ...snapshot,
    fps: cfgFps,
    duration: cfgDuration,
    cumulative: cfg.cumulative === true,
    interpolate: cfg.interpolate ?? "linear",
    scale: cfg.scale ?? "dynamic",
    headroom: cfg.headroom ?? 1,
    counter: cfg.counter ?? "auto",
    annotations: (cfg.annotations ?? []).map((a) => ({ t: parseDate(a.date), label: a.label })),
  });

  // display precision follows the data: integer datasets must never show
  // interpolated floats ("72.96") mid-transition
  let dataDecimals = 0;
  for (const value of dataset.series.flatMap((s) => s.points.map((p) => p.value))) {
    const str = String(value);
    const dot = str.indexOf(".");
    if (dot >= 0) dataDecimals = Math.max(dataDecimals, Math.min(3, str.length - dot - 1));
  }

  // rows the parser dropped lead the list: they are the one warning a reader must
  // not miss, and the terminal report prints only the first 8
  const warnings = [
    ...skippedDataWarning(report.errors, rows ? undefined : file),
    ...report.warnings.filter((w) => !(chart && w === NEGATIVE_VALUES)),
    ...timelineWarnings,
    ...colorWarnings,
    ...(durationClamped ? [`duration clamped to ${cfgDuration}s to stay within the ${Math.round(cfgFps * cfgDuration)} frame cap`] : []),
  ];

  const data: RaceData = {
    version: 1,
    compositionId: (cfg.compositionId ?? "race").replace(/[^a-zA-Z0-9_-]/g, "") || "race",
    title: cfg.title ?? humanized,
    eyebrow: cfg.eyebrow ?? "",
    source: cfg.source ?? "",
    width,
    height,
    fps: cfgFps,
    duration: cfgDuration,
    staticMode: dataset.staticMode || frames.length === 1,
    theme: {
      ...theme,
      showGridlines: cfg.gridlines ?? theme.showGridlines,
      // the accent marks the highlighted series, so the leader does not wear it as well
      leaderAccent: theme.leaderAccent === true && highlighted.size === 0,
      dateColor,
    },
    themeName: theme.name,
    ...(chart ? { chart } : {}),
    series,
    frames,
    facts: layoutFacts(frames, topN),
    annotations,
    topN,
    valueFormat: { mode: cfg.valueFormat ?? "compact", prefix: cfg.valuePrefix, suffix: cfg.valueSuffix, decimals: dataDecimals, ...(dataset.staticMode || frames.length === 1 ? { unitDecimals: unitDecimals(frames[0]?.values ?? []) } : {}) },
    gridlines: cfg.gridlines ?? theme.showGridlines,
    warnings,
    granularity: dataset.granularity,
    stepTimes: steps,
  };
  return { data, dataFilePath: file };
}

/** The series named in `highlight`: the whole text as one name, else its comma-separated parts. */
function highlightedSeries(names: string | undefined, series: readonly string[], warnings: string[]): Set<string> {
  const found = new Set<string>();
  if (!names?.trim()) return found;
  const find = (name: string): string | undefined => series.find((s) => s === name.trim()) ?? series.find((s) => s.toLowerCase() === name.trim().toLowerCase());
  const whole = find(names);
  for (const part of whole ? [whole] : names.split(",").filter((p) => p.trim())) {
    const match = find(part);
    if (match) found.add(match);
    else {
      const near = closest(part.trim(), series);
      warnings.push(`highlight: no series is called '${term(part.trim()).slice(0, 60)}'${near ? ` — did you mean '${term(near)}'?` : ""}`);
    }
  }
  return found;
}

/** Values from here on are written with the next compact unit (K, M, B, T: see `UNITS` in runtime.js). */
const UNIT_EDGES = [1e4, 1e6, 1e9, 1e12, Infinity];
/** T, B, M, K as in runtime.js: divisor and the decimals a running number has. */
const UNITS: [number, number][] = [[1e12, 2], [1e9, 2], [1e6, 2], [1e3, 1]];

/** A number with at most `most` decimals, rounded like the labels in runtime.js: 1.005 is 1.01, which toFixed() makes 1.00. */
const shortest = (v: number, most: number): string => v.toLocaleString("en-US", { maximumFractionDigits: most, useGrouping: false });

/**
 * Decimals per compact unit for a chart that stands still: no more than its
 * numbers need, so 1.2M and 950K, or 1.20M where 1.23M is next to it.
 */
export function unitDecimals(values: readonly (number | null)[]): number[] {
  const needed = UNITS.map(() => 0);
  for (const v of values) {
    const a = Math.abs(v ?? 0);
    if (a < UNIT_EDGES[0]!) continue;
    let i = a >= 1e12 ? 0 : a >= 1e9 ? 1 : a >= 1e6 ? 2 : 3;
    // 999,950 reads 1M, not 1000K
    while (i > 0 && Number(shortest(a / UNITS[i]![0], UNITS[i]![1])) >= 1000) i--;
    const [divisor, most] = UNITS[i]!;
    needed[i] = Math.max(needed[i]!, shortest(a / divisor, most).split(".")[1]?.length ?? 0);
  }
  return needed;
}

export function layoutFacts(frames: readonly Frame[], topN: number): LayoutFacts {
  const shown = new Set<number>();
  for (const f of frames) f.ranks.forEach((rank, k) => rank != null && (rank < topN || topN === 1) && shown.add(k));
  const series = [...shown].sort((a, b) => a - b);
  const peaks = UNIT_EDGES.map(() => 0);
  let low = 0;
  for (const f of frames) {
    for (const k of series) {
      const v = f.values[k];
      if (v == null) continue;
      const band = UNIT_EDGES.findIndex((edge) => Math.abs(v) < edge);
      if (Math.abs(v) > peaks[band]!) peaks[band] = Math.abs(v);
      if (v < low) low = v;
    }
  }
  const shapes = (texts: string[]): string[] => [...new Set(texts.filter(Boolean).map((text) => text.replace(/\d/g, "0")))];
  return {
    shown: series,
    peaks: peaks.filter((v, i) => v > 0 || i === 0),
    low,
    dates: shapes(frames.map((f) => f.dateLabel)),
    counters: shapes(frames.map((f) => f.counter)),
  };
}

/**
 * One warning for the rows the parser dropped — `validate` has the full list.
 * Nothing else on the build path mentions them, so a chart could otherwise be
 * built from partial data without a word (and exit 0).
 */
function skippedDataWarning(errors: readonly string[], file: string | undefined): string[] {
  if (errors.length === 0) return [];
  // the parser drops whole rows in long-format and JSON files ("row skipped");
  // a wide-format error is one cell of a row, the rest of the row still counts
  const unit = errors.every((e) => e.endsWith("row skipped")) ? "row" : "value";
  if (file === undefined) return [`${errors.length} data ${unit}(s) were skipped: ${errors.slice(0, 3).join("; ")}`];
  return [`${errors.length} data ${unit}(s) were skipped in ${shellSafe(file)} (first: ${errors[0]})`];
}

/**
 * Copy-pasteable for a shell: a path stays bare only while every one of its
 * characters is plain (letters, digits, `_ . / -`). Anything else — a space,
 * `data(1)`, `&`, `~`, `#`, a quote — gets single quotes, so the hint can be
 * pasted as it is printed.
 */
function shellSafe(p: string): string {
  return /^[A-Za-z0-9_.\/-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`;
}

/**
 * A series' own entry in a config map. A plain lookup would answer for a
 * series called `constructor`, `toString` or `__proto__` with the member every
 * object inherits — as a "color" that then fails validation.
 */
function own<T>(map: Record<string, T> | undefined, name: string): T | undefined {
  return map != null && Object.hasOwn(map, name) ? map[name] : undefined;
}

/** The palette in effect (race.json `palette`, else the theme's) with entries racechart cannot parse dropped and reported. */
function usablePalette(cfg: RaceConfig, theme: Theme, warnings: string[]): string[] {
  const own = Array.isArray(cfg.palette) && cfg.palette.length > 0;
  const source = own ? "race.json 'palette'" : `theme '${theme.name}'`;
  const out: string[] = [];
  (own ? cfg.palette! : theme.palette).forEach((c, i) => {
    if (isValidColor(c)) out.push(c.trim());
    else warnings.push(`palette entry ${i + 1} in ${source} is not a color racechart understands: '${term(String(c)).slice(0, 40)}' — skipped; use #hex, rgb(), hsl() or a CSS color name`);
  });
  if (out.length === 0) {
    warnings.push(`${source} has no usable colors — using the built-in default palette`);
    return [...defaultTheme.palette];
  }
  return out;
}

/**
 * Per-series overrides from the config `colors` map only. The data file never
 * supplies colors. Every value is validated — an invalid one would be silently
 * ignored by the canvas — and drops to the palette with a warning.
 */
function seriesOverrides(dataset: Dataset, cfg: RaceConfig, warnings: string[]): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const s of dataset.series) {
    const raw = own(cfg.colors, s.name);
    if (raw == null || raw === "") {
      out.set(s.name, undefined);
    } else if (isValidColor(raw)) {
      out.set(s.name, raw.trim());
    } else {
      warnings.push(invalidColorWarning(raw, s.name));
      out.set(s.name, undefined);
    }
  }
  return out;
}
