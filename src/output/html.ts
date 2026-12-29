import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fontFaceCSS, packageRoot } from "../core/themes.js";
import type { RaceData } from "../core/types.js";

function readAsset(rel: string): string {
  return readFileSync(join(packageRoot(), rel), "utf8");
}

/** Safe JSON embedding inside a <script> tag. */
export function embedJSON<T extends RaceData>(data: T): string {
  // Diagnostics and local font paths are not part of a shareable chart.
  const { warnings, theme, ...chart } = data;
  const { fontFiles, ...style } = theme as Record<string, unknown>;
  return JSON.stringify({ ...chart, theme: style }, null, 0)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** The single self-contained HTML file: data + runtime + player, zero network. */
export function renderStandaloneHTML(data: RaceData): string {
  const runtime = readAsset("assets/runtime.js");
  const player = readAsset("assets/player.js");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHTML(data.title || "racechart")}</title>
<style>
  ${fontFaceCSS(data.theme)}
  html,body{margin:0;height:100%;background:${cssColor(data.theme)};overflow:hidden}
  body{display:flex;align-items:center;justify-content:center}
  canvas{max-width:100vw;max-height:100vh;width:auto;height:auto;display:block}
</style>
</head>
<body>
<canvas id="race-canvas"></canvas>
<script>window.__RACE__=${embedJSON(data)};</script>
<script>${runtime}</script>
<script>${player}</script>
</body>
</html>
`;
}

function cssColor(theme: unknown): string {
  const t = theme as { colors?: { bg?: string } };
  return t.colors?.bg ?? "#0a0a0a";
}

function escapeHTML(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
