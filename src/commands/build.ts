import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildRace } from "../core/build.js";
import { renderStandaloneHTML } from "../output/html.js";
import { buildReport } from "../report.js";
import type { RaceConfig } from "../core/types.js";

export interface CmdFlags {
  json?: boolean;
  out?: string;
  [k: string]: unknown;
}

export async function cmdBuild(dataPath: string, cfg: RaceConfig, flags: CmdFlags): Promise<number> {
  const { data } = await buildRace(dataPath, cfg);
  const out = resolve(flags.out ?? "race.html");
  writeFileSync(out, renderStandaloneHTML(data));
  const report = buildReport(data, out);
  if (flags.quiet) {
    for (const warning of data.warnings) console.error(warning);
  } else if (flags.json) {
    console.log(JSON.stringify({ ...report.json, warnings: data.warnings }, null, 2));
  } else {
    console.log(report.text);
  }
  return 0;
}
