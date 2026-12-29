import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { type BuildOptions, buildRace, unitDecimals } from "../core/build.js";
import { renderStandaloneHTML } from "../output/html.js";
import { snapshotHTML } from "../output/snapshot.js";
import { nearestStep } from "../core/timeline.js";
import { parseDate } from "../core/dates.js";
import { RaceError } from "../core/errors.js";
import type { ChartType, RaceConfig, RaceData } from "../core/types.js";
import type { CmdFlags } from "./build.js";

/**
 * racechart image — a static chart PNG.
 *   dateless CSV          → pure static bar chart
 *   dated CSV             → freeze a moment via --at <date> or --t <sec|pct>
 *   --poster              → 2x resolution (thumbnail quality)
 *   --frame N             → exact frame index (used by the agent check loop)
 */
export async function cmdImage(dataPath: string, cfg: RaceConfig, flags: CmdFlags, chart?: ChartType): Promise<number> {
  const { out, frame, frames, info, warnings } = await renderImage(dataPath, cfg, flags, { chart });
  if (flags.quiet) {
    for (const warning of warnings) console.error(warning);
  } else if (flags.json) {
    console.log(JSON.stringify({ ok: true, out, frame, frames, info, warnings }, null, 2));
  } else {
    console.log(`racechart → ${out}  (${info})`);
    for (const w of warnings.slice(0, 8)) console.log(`  · ${w}`);
  }
  return 0;
}

/** What is drawn, and the numbers when they are not in a file. */
export type Source = Pick<BuildOptions, "rows" | "chart">;

export interface ImageReport {
  out: string;
  /** index of the frame that is shown, and how many there are */
  frame: number;
  frames: number;
  info: string;
  /** of the PNG */
  width: number;
  height: number;
  warnings: string[];
}

export async function renderImage(dataPath: string, cfg: RaceConfig, flags: CmdFlags, source: Source = {}): Promise<ImageReport> {
  const table = source.chart === "table";
  const at = flags.frame == null && flags.at != null ? parseDate(String(flags.at)) : undefined;
  const useLast = flags.frame == null && flags.t == null;
  const tableAt = table ? at ?? (useLast ? "last" : undefined) : undefined;
  const { data } = await buildRace(dataPath, cfg, { ...source, tableAt, imageAt: table ? undefined : at });
  const scale = flags.poster ? 2 : 1;

  let frameIdx: number;
  const F = data.frames.length;
  if (tableAt != null) {
    frameIdx = data.frames.at(-1)!.t > 0 ? F - 1 : 0;
  } else if (flags.frame != null) {
    frameIdx = clampInt(Number(flags.frame), 0, F - 1);
  } else if (flags.at != null) {
    frameIdx = frameForDate(data, String(flags.at));
  } else if (flags.t != null) {
    const tv = String(flags.t).trim();
    const pos = tv.endsWith("%") ? (parseFloat(tv) / 100) * (F - 1) : parseFloat(tv) * data.fps;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i.test(tv) || !Number.isFinite(pos)) throw new RaceError(`--t '${tv}' is not a number or percent`, "Use seconds (--t 12.5) or a percent (--t 50%).");
    frameIdx = clampInt(Math.round(pos), 0, F - 1);
  } else if (data.staticMode) {
    frameIdx = 0;
  } else {
    // no moment given: freeze at the last step (the "current" state)
    frameIdx = F - 1;
  }

  // numbers that stand still need no zeros to keep their width
  {
    const { values } = data.frames[frameIdx]!;
    data.valueFormat.unitDecimals = unitDecimals(values);
  }

  // A snapshot uses a private directory even when multiple posts share a name.
  const out = resolve(flags.out ?? (table ? "table.png" : "race.png"));
  let dir: string;
  try {
    dir = mkdtempSync(join(dirname(out), ".racechart-image-"));
  } catch (e) {
    throw new RaceError("Cannot create a temporary directory beside the output", (e as Error).message);
  }
  const htmlTmp = join(dir, "frame.html");
  try {
    // The layout is baked into `facts`, so a still ships only its own frame and
    // the opening one (the table compares with it).
    const frames = frameIdx > 0 ? [data.frames[0]!, data.frames[frameIdx]!] : [data.frames[0]!];
    writeFileSync(htmlTmp, renderStandaloneHTML({ ...data, frames }));
    const query = `t=${data.frames[frameIdx]!.t}&scale=${scale}`;
    snapshotHTML(htmlTmp, {
      width: data.width * scale,
      height: data.height * scale,
      out,
      query,
      timeoutMs: 180000,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const info = data.staticMode ? "static chart" : `frame ${frameIdx + 1}/${F} — ${data.frames[frameIdx]!.dateLabel}`;
  return { out, frame: frameIdx, frames: F, info, width: data.width * scale, height: data.height * scale, warnings: data.warnings };
}

export function frameForDate(data: RaceData, at: string): number {
  const target = parseDate(at);
  const steps = data.stepTimes;
  const best = nearestStep(steps, target);
  const F = data.frames.length;
  if (F <= 1 || steps.length <= 1) return 0;
  return clampInt(Math.round((best / (steps.length - 1)) * (F - 1)), 0, F - 1);
}

function clampInt(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, Math.round(v)));
}
