import type { RaceData } from "./core/types.js";

const STEP_UNITS: Record<string, string> = { day: "days", month: "months", quarter: "quarters", year: "years" };

/** Human-readable report printed after a build; also used for --json. */
export function buildReport(data: RaceData, outPath: string): { text: string; json: Record<string, unknown> } {
  const gran = granLabel(data);
  const frames = data.frames.length;
  const lines = [
    `racechart → ${outPath}`,
    `  series: ${data.series.length} · steps: ${gran} · frames: ${frames}${data.staticMode ? " (static)" : ` (${(data.duration).toFixed(0)}s @ ${data.fps}fps)`}`,
    `  range: ${data.frames[0]?.dateLabel || "—"} → ${data.frames[frames - 1]?.dateLabel || "—"}`,
    `  theme: ${data.themeName} · ${data.width}×${data.height}`,
  ];
  if (data.annotations.length > 0) lines.push(`  annotations: ${data.annotations.length}`);
  if (data.warnings.length > 0) {
    lines.push(`  warnings: ${data.warnings.length}`);
    for (const w of data.warnings.slice(0, 8)) lines.push(`    · ${w}`);
    if (data.warnings.length > 8) lines.push(`    · …and ${data.warnings.length - 8} more`);
  }
  return {
    text: lines.join("\n"),
    json: {
      ok: true,
      out: outPath,
      series: data.series.length,
      steps: data.stepTimes.length,
      granularity: data.granularity,
      frames,
      static: data.staticMode,
      duration: data.duration,
      fps: data.fps,
      width: data.width,
      height: data.height,
      theme: data.themeName,
      range: [data.frames[0]?.dateLabel ?? null, data.frames[frames - 1]?.dateLabel ?? null],
      warnings: data.warnings,
    },
  };
}

/** "26 years" — from the data itself (RaceData.granularity + step count), independent of the on-screen counter. */
function granLabel(data: RaceData): string {
  if (data.staticMode || data.granularity === "static") return "static";
  const unit = STEP_UNITS[data.granularity] ?? "steps";
  return `${data.stepTimes.length} ${unit}`;
}
