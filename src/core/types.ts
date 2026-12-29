/** Shared types for the racechart pipeline. */

export type Granularity = "static" | "day" | "month" | "quarter" | "year";

export interface SeriesMeta {
  name: string;
  color: string;
  /** named in `highlight` */
  highlight?: boolean;
}

export interface SeriesPoints {
  name: string;
  points: { t: number; value: number }[]; // sorted by t, t = epoch days
}

export interface Dataset {
  /**
   * First-appearance order — the order in which series get their first data
   * point (row order for long CSV/JSON; for wide CSV, column order as long as
   * every series has a value in the first row, otherwise the order of first
   * non-empty cells, rows top-down and columns left-to-right). Not sorted by
   * value. Rank tie-breaks follow this order (the timeline's sort is stable).
   */
  series: SeriesPoints[];
  tStart: number;
  tEnd: number;
  granularity: Granularity;
  staticMode: boolean;
}

export interface Frame {
  /** timeline position in seconds */
  t: number;
  /** per-series value, null if absent */
  values: (number | null)[];
  /** eased float rank (0-based), null if absent: the order of `values`, a swap centred on the moment two of them cross */
  ranks: (number | null)[];
  /** the series between two places, first painted first: falling bars, then the climbing ones on top (absent when nothing swaps) */
  paint?: number[];
  /** eased row count (present series): a newborn grows the strip instead of teleporting every bar */
  rows: number;
  /** e.g. "Nov 2025" */
  dateLabel: string;
  /** e.g. "Day 33/355", "" when off */
  counter: string;
  /** x-axis max at this frame (value units) */
  xmax: number;
}

export interface Annotation {
  t: number; // timeline seconds when it appears
  label: string;
}

/**
 * What the layout has to know about the whole race. Baked, so the renderer
 * neither scans the frames nor needs all of them: a still that ships two frames
 * has the columns of the video.
 */
export interface LayoutFacts {
  /** the series that are ever in the top N, as indices */
  shown: number[];
  /** their largest magnitude below each compact unit and overall: what the value column has to hold */
  peaks: number[];
  /** their smallest value */
  low: number;
  /** the date labels and counters on screen, one per shape: every digit is a 0 */
  dates: string[];
  counters: string[];
}

/** The only chart shape besides the bar race: a two-moment comparison table. */
export type ChartType = "table";

/** A title card before or after the race. */
export interface FilmCard {
  duration: number;
  title: string;
  subtitle: string;
}

/** The scenes of a video, drawn on the race's canvas; `race` is the seconds of the race with its hold. */
export interface Film {
  intro: FilmCard | null;
  outro: FilmCard | null;
  race: number;
}

export interface RaceData {
  /** set in a video only */
  film?: Film;
  version: 1;
  compositionId: string;
  title: string;
  eyebrow: string;
  source: string;
  width: number;
  height: number;
  fps: number;
  duration: number; // seconds; 0 for static
  staticMode: boolean;
  theme: unknown; // theme token object (merged)
  themeName: string;
  /** absent: bars */
  chart?: ChartType;
  /** the chart moves (it is for a video), so its layout has to hold for every frame */
  motion?: boolean;
  facts: LayoutFacts;
  series: SeriesMeta[];
  frames: Frame[];
  annotations: Annotation[];
  topN: number;
  valueFormat: { mode: "compact" | "number" | "currency" | "percent"; prefix?: string; suffix?: string; decimals?: number; unitDecimals?: number[] };
  gridlines: boolean;
  warnings: string[];
  /** step granularity of the dataset: day | month | quarter | year, or static */
  granularity: string;
  /** epoch-day time of each step (for --at lookups); [0] when static */
  stepTimes: number[];
}

export interface RaceConfig {
  title?: string;
  eyebrow?: string;
  source?: string;
  size?: "16:9" | "9:16" | "1:1" | "4:5";
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  top?: number;
  theme?: string;
  colors?: Record<string, string>;
  /** series to stand out in the accent color, comma-separated; the others turn neutral */
  highlight?: string;
  palette?: string[];
  valueFormat?: "compact" | "number" | "currency" | "percent";
  valuePrefix?: string;
  valueSuffix?: string;
  scale?: "dynamic" | "fixed";
  cumulative?: boolean;
  interpolate?: "linear" | "step" | "smooth";
  counter?: "auto" | "off";
  gridlines?: boolean;
  annotations?: { date: string; label: string }[];
  headroom?: number;
  compositionId?: string;
  intro?: { duration?: number; title?: string; subtitle?: string };
  outro?: { duration?: number; title?: string; subtitle?: string };
  /** seconds the final frame stays on screen after the race (video only) */
  hold?: number;
}
