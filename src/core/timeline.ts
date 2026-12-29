import type { Dataset, Frame, Annotation } from "./types.js";
import { dateLabel, counterLabel } from "./dates.js";

export interface TimelineOptions {
  /** Tables sample the opening and a precise data step, independent of video FPS. */
  tableAt?: number | "last";
  /** Pin a still to the nearest data date, even between animation frames. */
  imageAt?: number;
  fps: number;
  duration: number; // seconds
  cumulative: boolean;
  interpolate: "linear" | "step" | "smooth";
  scale: "dynamic" | "fixed";
  headroom: number;
  counter: "auto" | "off";
  annotations: { t: number; label: string }[]; // t in epoch days
}

export function nearestStep(steps: number[], day: number): number {
  let best = 0;
  for (let i = 1; i < steps.length; i++) {
    if (Math.abs(steps[i]! - day) < Math.abs(steps[best]! - day)) best = i;
  }
  return best;
}

export interface TimelineResult {
  frames: Frame[];
  annotations: Annotation[];
  totalSteps: number;
  steps: number[];
  warnings: string[];
}

// 15 significant digits: it strips the binary noise of interpolation
// (0.30000000000000004 → 0.3) and keeps every digit a CSV value can carry.
// At 6, 1402112000 collapsed to 1402110000 and a `number` label showed a
// number that is not in the data.
function sig(v: number, digits = 15): number {
  if (v === 0 || !Number.isFinite(v)) return v;
  const r = Number(v.toPrecision(digits));
  return r === 0 ? 0 : r;
}

function easeInOutCubic(u: number): number {
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

/** 0 before the window, 1 after it, an S-curve inside. */
function smoothstep(u: number): number {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function catmull(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  );
}

interface Pt { i: number; v: number }

interface Boundary {
  count: number; // series present
  max: number; // max present value
}

/**
 * Build the pre-baked frame timeline: the single source of truth for all
 * motion. Values interpolate across steps. A frame's order is the order of the
 * values it shows, and a swap eases around the moment two values cross, so a
 * bar is never drawn above one that is larger for longer than the swap takes.
 * The row count eases between steps, so a newborn series grows the strip
 * instead of teleporting every existing bar into a new layout in one frame.
 *
 * Per-frame work is O(N log P) for the values and close to O(N) for the order
 * (frames are nearly sorted already).
 */
export function buildFrames(ds: Dataset, opts: TimelineOptions): TimelineResult {
  const n = ds.series.length;
  const warnings: string[] = [];

  // ---- steps (union of all point times)
  const stepSet = new Set<number>();
  for (const s of ds.series) for (const p of s.points) stepSet.add(p.t);
  const steps = [...stepSet].sort((a, b) => a - b);
  const staticMode = ds.staticMode || steps.length <= 1;
  const S = steps.length;

  const stepIdx = new Map<number, number>();
  steps.forEach((t, i) => stepIdx.set(t, i));

  // ---- per-series points as [stepIdx, value], cumulative if requested
  const seriesPts: Pt[][] = ds.series.map((s) => {
    const pts = s.points.map((p) => ({ i: stepIdx.get(p.t)!, v: p.value }));
    if (opts.cumulative) {
      let acc = 0;
      for (const p of pts) {
        acc += p.v;
        p.v = acc;
      }
    }
    return pts;
  });

  // Presence and the largest value per step, gaps in a sparse series filled in.
  // Frames advance monotonically, so only two steps need to stay in memory.
  const boundaryCache = new Map<number, Boundary>();
  function presentValue(k: number, i: number): number | null {
    return (seriesPts[k]![0]?.i ?? Infinity) > i ? null : valueAt(k, i);
  }
  function boundary(i: number): Boundary {
    const cached = boundaryCache.get(i);
    if (cached) return cached;
    let count = 0;
    let max = 0;
    for (let k = 0; k < n; k++) {
      const value = presentValue(k, i);
      if (value == null) continue;
      count++;
      if (value > max) max = value;
    }
    const b = { count, max };
    if (boundaryCache.size === 2) boundaryCache.delete(boundaryCache.keys().next().value!);
    boundaryCache.set(i, b);
    return b;
  }

  // ---- value at continuous step position for series k
  function valueAt(k: number, pos: number): number | null {
    const pts = seriesPts[k]!;
    if (pts.length === 0) return null;
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (pos >= last.i) return last.v; // hold after end
    if (pos < first.i - 1) return null; // not yet born
    if (pos < first.i) {
      // entering: grow from 0 across the segment before the first point
      const u = pos - (first.i - 1);
      if (opts.interpolate === "step") return 0;
      return first.v * Math.max(0, u);
    }
    // bracketing segment via binary search: j = last point with i <= pos
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pts[mid]!.i <= pos) lo = mid;
      else hi = mid - 1;
    }
    const a = pts[lo]!;
    if (lo === pts.length - 1 || pos === a.i) return a.v;
    const b = pts[lo + 1]!;
    const u = (pos - a.i) / (b.i - a.i);
    if (opts.interpolate === "step") return a.v;
    if (opts.interpolate === "smooth") {
      const p0 = pts[lo - 1]?.v ?? a.v;
      const p3 = pts[lo + 2]?.v ?? b.v;
      return Math.max(0, catmull(p0, a.v, b.v, p3, u));
    }
    return lerp(a.v, b.v, u);
  }

  /** 1 for a series that only enters after the first date: its 0 ranks behind a real one. */
  const unborn = (k: number): number => (presentValue(k, 0) == null ? 1 : 0);

  /** Which of two series tied at step i comes first: the one ahead at the next step where they differ. */
  function tieBreak(a: number, b: number, i: number): number {
    for (let next = i + 1; next < S; next++) {
      const diff = (presentValue(b, next) ?? 0) - (presentValue(a, next) ?? 0);
      if (diff !== 0) return diff;
    }
    return a - b;
  }

  const target = typeof opts.tableAt === "number" ? nearestStep(steps, opts.tableAt) : S - 1;
  const table = opts.tableAt != null;
  const F = staticMode ? 1 : table ? 2 : Math.max(2, Math.min(20000, Math.round(opts.duration * opts.fps) + 1));
  const frames: Frame[] = [];
  const exact = opts.imageAt == null ? -1 : nearestStep(steps, opts.imageAt);
  const pin = exact < 0 ? -1 : Math.round((exact / Math.max(1, S - 1)) * (F - 1));

  // ---- global max for fixed scale
  let globalMax = 0;
  for (let k = 0; k < n; k++) {
    for (const p of seriesPts[k]!) globalMax = Math.max(globalMax, p.v);
  }

  // The settled order of every frame: places[f * n + k] is series k's place, and
  // `order` carries the previous frame's sorting into the next one.
  const places = new Int32Array(F * n).fill(-1);
  const order: number[] = [];

  let lastStep = -1;
  for (let f = 0; f < F; f++) {
    const pos = staticMode ? 0 : f === pin ? exact : (f * target) / (F - 1);
    const i0 = Math.min(Math.floor(pos), S - 1);
    const i1 = Math.min(i0 + 1, S - 1);
    const u = pos - i0;
    const ease = easeInOutCubic(u);

    const b0 = boundary(i0);
    const b1 = boundary(i1);

    // values
    const values: (number | null)[] = new Array(n).fill(null);
    for (let k = 0; k < n; k++) {
      values[k] = valueAt(k, pos);
    }

    // Insertion sort, largest first. A tie keeps the order it had, and the race
    // starts in the order its first ties resolve to: equal values never swap, and
    // bars that all start at 100 do not jump apart in the first frame. A newborn
    // starts at the bottom (its value starts at 0) and climbs as it grows.
    for (let k = 0; k < n; k++) if (values[k] != null && (f === 0 || places[(f - 1) * n + k] === -1)) order.push(k);
    if (f === 0) order.sort((a, b) => values[b]! - values[a]! || unborn(a) - unborn(b) || tieBreak(a, b, i0));
    for (let i = 1; i < order.length; i++) {
      const k = order[i]!;
      const v = values[k]!;
      let j = i - 1;
      while (j >= 0 && values[order[j]!]! < v) {
        order[j + 1] = order[j]!;
        j--;
      }
      order[j + 1] = k;
    }
    order.forEach((k, place) => (places[f * n + k] = place));

    // rows: eased between the boundaries' present-series counts
    const rows = staticMode ? b1.count : lerp(b0.count, b1.count, ease);

    // scale: linear with the values, not eased like the ranks. An eased
    // xmax lags the linearly growing values early in a segment and catches up
    // late, so v / xmax overshot mid-segment (0.836 -> 0.726 within six frames
    // of Apple 2010->2011): the leader's share of the scale breathed, and with
    // a label-bound bar scale every follower breathed with it.
    // The scale also never undercuts what is on screen: in `step` mode the
    // values hold while a sliding xmax would already travel toward the next
    // step's maximum (a step-down 5,000 -> 115 inflated the bar to 3.7x the
    // canvas), so it holds with them and both jump at the step; `smooth` can
    // overshoot its endpoints, so the frame's largest value is the floor. In
    // `linear` mode the interpolated maximum is never below a value (each
    // value is the same lerp of numbers below the two maxima), so it is
    // exactly what it was.
    let currentMax = 0;
    for (let k = 0; k < n; k++) {
      const v = values[k]!;
      if (v != null && v > currentMax) currentMax = v;
    }
    const trackMax = opts.interpolate === "step" ? b0.max : Math.max(lerp(b0.max, b1.max, u), currentMax);
    let xmax = staticMode ? b1.max : Math.max(trackMax, 1e-9);
    if (opts.scale === "fixed") globalMax = Math.max(globalMax, currentMax);
    xmax = xmax || 1; // avoid division by zero on static all-zero charts
    xmax *= opts.headroom;

    const near = Math.round(pos);
    const prior = frames[f - 1];
    const sameStep = prior && near === lastStep;
    lastStep = near;
    frames.push({
      t: staticMode || !target ? 0 : table ? f * opts.duration : f / opts.fps,
      values: values.map((v) => (v == null ? null : sig(v))),
      ranks: [], // eased below, once every frame's order is known
      rows: Math.round(rows * 1000) / 1000,
      dateLabel: sameStep ? prior.dateLabel : staticMode ? "" : dateLabel(steps[near]!, ds.granularity),
      counter: sameStep ? prior.counter : opts.counter === "off" || staticMode ? "" : counterLabel(near, S, ds.granularity),
      xmax: sig(xmax),
    });
  }

  const half = swapHalfWindow(opts, S);
  settleEnds(places, F, n, half, pin);
  easeRanks(frames, places, n, half, pin);

  // Smooth interpolation can crest above every source sample.
  if (opts.scale === "fixed") {
    const xmax = sig((globalMax || 1) * opts.headroom);
    for (const frame of frames) frame.xmax = xmax;
  }

  if (table) return { frames, annotations: [], totalSteps: S, steps, warnings };

  // ---- annotations → timeline seconds
  const annotations: Annotation[] = [];
  for (const a of opts.annotations) {
    let idx = -1;
    for (let i = 0; i < S; i++) {
      if (steps[i]! <= a.t) idx = i;
      else break;
    }
    if (idx === -1) {
      warnings.push(`annotation '${a.label}' is dated before the data starts — skipped`);
      continue;
    }
    annotations.push({
      t: staticMode ? 0 : (idx / Math.max(1, S - 1)) * opts.duration,
      label: a.label,
    });
  }
  annotations.sort((a, b) => a.t - b.t);

  return { frames, annotations, totalSteps: S, steps, warnings };
}

/** A swap takes at most this long on either side of the crossing. */
const SWAP_HALF_SECONDS = 0.4;

/**
 * Half the length of a swap, in frames. Short steps get shorter swaps, so a
 * fast race stays readable; a crossing is still never a jump cut.
 */
function swapHalfWindow(opts: TimelineOptions, steps: number): number {
  const interval = opts.duration / Math.max(1, steps - 1);
  return Math.min(SWAP_HALF_SECONDS, Math.max(0.15, interval * 0.75)) * opts.fps;
}

/**
 * Give a swap close to either end of the timeline the time it needs: the first
 * order holds for half a swap, and the last one is reached half a swap early.
 * Without this a crossing in the last frames (in `step` mode every change on the
 * last date) would be a jump cut. The frame pinned to a data date stays exact.
 */
function settleEnds(places: Int32Array, F: number, n: number, half: number, exact: number): void {
  const lead = Math.min(Math.floor(half), Math.floor((F - 1) / 2));
  const sameSeries = (f: number, g: number): boolean => {
    for (let k = 0; k < n; k++) if ((places[f * n + k] === -1) !== (places[g * n + k] === -1)) return false;
    return true;
  };
  const copy = (from: number, f: number): void => {
    if (f !== exact) places.copyWithin(f * n, from * n, (from + 1) * n);
  };
  // a series born inside such a stretch has to climb from the bottom, so the order stays as it is there
  for (let f = 1; f < lead && sameSeries(0, f); f++) copy(0, f);
  if (F > lead && sameSeries(F - 1 - lead, F - 1)) for (let f = F - lead; f < F - 1; f++) copy(F - 1, f);
}

/**
 * Turn each frame's settled order into eased ranks. A series that changes
 * place moves along an S-curve centred on the frame where the change happens;
 * several changes close together add up, so a pair trading places back and
 * forth wobbles instead of jumping. The window shrinks towards both ends of the
 * timeline: the first and the last frame always show the exact order. So does
 * `exact`, the frame pinned to a data date.
 *
 * Bars that are between two places also get a paint order: the ones that fall
 * go first, the ones that climb are painted on top of them.
 */
function easeRanks(frames: Frame[], places: Int32Array, n: number, half: number, exact: number): void {
  const F = frames.length;
  const speed = new Float32Array(F * n);
  for (let k = 0; k < n; k++) {
    let born = 0;
    while (born < F && places[born * n + k] === -1) born++;
    const changes: { at: number; by: number }[] = [];
    for (let f = born + 1; f < F; f++) {
      const by = places[f * n + k]! - places[(f - 1) * n + k]!;
      if (by !== 0) changes.push({ at: f - 0.5, by });
    }
    let from = 0;
    for (let f = 0; f < F; f++) {
      if (f < born) {
        frames[f]!.ranks.push(null);
        continue;
      }
      let rank = places[f * n + k]!;
      const h = Math.min(half, f, F - 1 - f) + 0.5;
      while (from < changes.length && changes[from]!.at <= f - half - 0.5) from++;
      for (let c = from; f !== exact && c < changes.length && changes[c]!.at < f + h; c++) {
        const { at, by } = changes[c]!;
        if (at <= f - h) continue;
        const done = smoothstep((f - at + h) / (2 * h));
        rank += at < f ? by * (done - 1) : by * done;
        speed[f * n + k]! += by * done * (1 - done);
      }
      frames[f]!.ranks.push(Math.round(rank * 1000) / 1000);
    }
  }
  for (let f = 0; f < F; f++) {
    const ranks = frames[f]!.ranks;
    const moving: number[] = [];
    for (let k = 0; k < n; k++) if (ranks[k] != null && !Number.isInteger(ranks[k])) moving.push(k);
    if (moving.length > 1) frames[f]!.paint = moving.sort((a, b) => speed[f * n + b]! - speed[f * n + a]! || a - b);
  }
}
