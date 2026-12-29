import { term } from "./errors.js";

/**
 * Color validation and collision-free palette assignment. Pure: no fs, no
 * network, deterministic for a given input.
 *
 * Why not `hash(name) % palette.length`: hashes collide far sooner than people
 * expect (6 series on a 6-color palette regularly land on 3 colors), and an
 * invalid string handed to the canvas is silently ignored, so the bar keeps
 * whatever `fillStyle` was set before it.
 */

/** [r, g, b] 0-255; alpha is not part of a color's identity here (it only matters for the invisible-bar warning). */
export type RGB = readonly [number, number, number];
type Lab = readonly [number, number, number];

// CSS named colors (CSS Color 4 §"Named colors" + `transparent`), name:hex.
const NAMED_COLORS =
  "aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000" +
  " blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00" +
  " chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b" +
  " darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b darkmagenta:8b008b" +
  " darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f" +
  " darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493" +
  " deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0" +
  " forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080" +
  " green:008000 greenyellow:adff2f grey:808080" +
  " honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5" +
  " lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff lightgoldenrodyellow:fafad2" +
  " lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa" +
  " lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6" +
  " magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371" +
  " mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa" +
  " mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500" +
  " orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5" +
  " peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f" +
  " royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0" +
  " skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c" +
  " teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5" +
  " yellow:ffff00 yellowgreen:9acd32 transparent:00000000";

const NAMED: ReadonlyMap<string, string> = new Map(
  NAMED_COLORS.split(" ").map((pair) => {
    const i = pair.indexOf(":");
    return [pair.slice(0, i), "#" + pair.slice(i + 1)];
  }),
);

/**
 * A CSS number, exactly as the canvas reads it: optional sign, digits with an
 * optional fraction, optional exponent. The fraction needs digits after the
 * dot — `10.` and `1.e2` are two tokens to CSS, not a number — and the
 * exponent needs its digits. Anything looser is accepted here and dropped there.
 */
const NUMBER_SOURCE = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
const NUMBER = new RegExp(`^${NUMBER_SOURCE}$`);
const HUE = new RegExp(`^(${NUMBER_SOURCE})(deg|grad|rad|turn)?$`);
const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const FUNC = /^([a-z]+)\(([\s\S]*)\)$/;

/**
 * Whitespace as CSS defines it — space, tab, LF, form feed, CR — the only kind
 * the canvas treats as a separator. Every other space-like character (NBSP,
 * BOM, line separator, …) is just an invalid character in the value.
 */
const CSS_WS_CLASS = "[ \\t\\n\\f\\r]";
const CSS_WS = new RegExp(CSS_WS_CLASS, "g");
const EDGE_WS = new RegExp(`^${CSS_WS_CLASS}+|${CSS_WS_CLASS}+$`, "g");
const trimCSS = (s: string): string => s.replace(EDGE_WS, "");

/** CSS keywords are ASCII case-insensitive only: a Kelvin sign is no `k`. */
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * Parse a CSS color into sRGB, or return null when the canvas would reject it.
 * Accepted: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()/rgba()/hsl()/hsla()`
 * with numeric arguments, and the CSS named colors. Deliberately conservative:
 * anything newer (lab(), color-mix(), ...) is treated as invalid so it falls
 * back to a palette color instead of being silently dropped by the canvas.
 *
 * Two rules are easy to get wrong and were: a number needs digits after its
 * dot, and only CSS whitespace separates tokens (see NUMBER_SOURCE, CSS_WS).
 * Both let a value through here that the canvas then dropped, leaving the bar
 * in whatever color was set before it.
 */
export function parseColor(input: string): RGB | null {
  return parse(input)?.rgb ?? null;
}

/** The alpha a color draws with — 0 for `transparent`, `#0000`, `rgba(r,g,b,0)`; null when the color is invalid. */
export function colorAlpha(input: string): number | null {
  return parse(input)?.alpha ?? null;
}

/** Valid CSS that would draw no bar at all. */
export function isInvisibleColor(input: unknown): boolean {
  return typeof input === "string" && (colorAlpha(input) ?? 1) <= 0;
}

/** A color and the alpha it draws with (alpha is not part of a color's identity, see RGB). */
interface Parsed {
  rgb: RGB;
  alpha: number;
}

function parse(input: string): Parsed | null {
  if (typeof input !== "string") return null;
  const s = asciiLower(trimCSS(input));
  if (s === "" || /\s/.test(s.replace(CSS_WS, ""))) return null;

  const hex = HEX.exec(s);
  if (hex) {
    let h = hex[1]!;
    const alphaHex = h.length === 4 ? h[3]! + h[3]! : h.length === 8 ? h.slice(6) : null;
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const rgb: RGB = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    return { rgb, alpha: alphaHex === null ? 1 : parseInt(alphaHex, 16) / 255 };
  }
  const named = NAMED.get(s);
  if (named) return parse(named);

  const fn = FUNC.exec(s);
  if (!fn) return null;
  const legacy = fn[2]!.includes(","); // `a, b, c` vs the modern `a b c`
  const args = splitArgs(fn[2]!);
  if (!args) return null;
  const [a0, a1, a2, a3] = args as (string | undefined)[];
  const a = a3 !== undefined ? alpha(a3) : null;
  if (a === null && a3 !== undefined) return null;
  const alphaValue = a === null ? 1 : Math.min(1, Math.max(0, a)); // clamped like CSS
  if (fn[1] === "rgb" || fn[1] === "rgba") {
    // legacy comma syntax must not mix numbers and percentages (the canvas drops it); modern syntax may
    const mixed = a0!.endsWith("%") !== a1!.endsWith("%") || a1!.endsWith("%") !== a2!.endsWith("%");
    if (mixed && legacy) return null;
    const r = channel(a0!), g = channel(a1!), b = channel(a2!);
    if (r === null || g === null || b === null) return null;
    return { rgb: [r, g, b], alpha: alphaValue };
  }
  if (fn[1] === "hsl" || fn[1] === "hsla") {
    const h = hue(a0!), sat = ratio(a1!, legacy), light = ratio(a2!, legacy);
    if (h === null || sat === null || light === null) return null;
    return { rgb: hslToRgb(h, sat, light), alpha: alphaValue };
  }
  return null;
}

export function isValidColor(s: unknown): s is string {
  return typeof s === "string" && parseColor(s) !== null;
}

/** Warning for a series color that is valid CSS and draws nothing. */
export function invisibleColorWarning(color: string, series: string): string {
  return `color '${term(color).slice(0, 40)}' for '${term(series)}' makes the bar invisible`;
}

/** `"r,g,b"` identity for a color string (so `#fff`, `#ffffff` and `white` are one color); null when invalid. */
export function colorKey(s: string): string | null {
  const rgb = parseColor(s);
  return rgb ? `${rgb[0]},${rgb[1]},${rgb[2]}` : null;
}

/** Function arguments: `a, b, c[, a]` or `a b c[/ a]` — exactly three channels, never a mix of both styles. */
function splitArgs(body: string): string[] | null {
  const s = trimCSS(body);
  if (s === "") return null;
  if (s.includes(",")) {
    if (s.includes("/")) return null;
    const parts = s.split(",").map(trimCSS);
    return parts.length === 3 || parts.length === 4 ? parts : null;
  }
  const slash = s.split("/");
  if (slash.length > 2) return null;
  const parts = trimCSS(slash[0]!).split(/[ \t\n\f\r]+/);
  if (parts.length !== 3) return null;
  if (slash[1] !== undefined) parts.push(trimCSS(slash[1]));
  return parts;
}

function number(s: string): number | null {
  if (!NUMBER.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function percent(s: string): number | null {
  if (!s.endsWith("%")) return null;
  const n = number(s.slice(0, -1));
  return n === null ? null : n / 100;
}

/**
 * hsl() saturation/lightness as 0-1: a percentage, or (modern syntax only) a
 * number meaning percent. Out-of-range numbers are refused: the canvas does
 * not simply clamp those, so we could not reproduce the color it would draw.
 */
function ratio(s: string, legacy: boolean): number | null {
  if (s.endsWith("%")) {
    const n = number(s.slice(0, -1));
    return n === null ? null : n / 100;
  }
  const n = legacy ? null : number(s);
  return n === null || n < 0 || n > 100 ? null : n / 100;
}

/** rgb() channel: number 0-255 or percentage, clamped like CSS does. */
function channel(s: string): number | null {
  let v = number(s);
  if (v === null && s.endsWith("%")) {
    const p = number(s.slice(0, -1));
    if (p !== null) v = (p * 255) / 100;
  }
  return v === null ? null : Math.min(255, Math.max(0, Math.round(v)));
}

/** hsl() hue: a number (degrees) or number + deg/grad/rad/turn, normalized to degrees. */
function hue(s: string): number | null {
  const m = HUE.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  switch (m[2]) {
    case "grad": return (n * 360) / 400;
    case "rad": return (n * 180) / Math.PI;
    case "turn": return n * 360;
    default: return n;
  }
}

function alpha(s: string): number | null {
  const n = number(s);
  if (n !== null) return n;
  return percent(s);
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const deg = ((h % 360) + 360) % 360;
  s = Math.min(1, Math.max(0, s)); // clamped like CSS
  l = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((deg / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b]: [number, number, number] =
    deg < 60 ? [c, x, 0] : deg < 120 ? [x, c, 0] : deg < 180 ? [0, c, x] : deg < 240 ? [0, x, c] : deg < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** sRGB → CIE Lab (D65). */
function rgbToLab([r, g, b]: RGB): Lab {
  const lin = (v: number): number => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const R = lin(r), G = lin(g), B = lin(b);
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 color difference (ΔE76). */
function deltaE(a: Lab, b: Lab): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/** Used only when a palette has no valid color at all, so bars stay visible. */
const LAST_RESORT_COLOR = "#808080";

interface Usable {
  color: string;
  key: string;
  lab: Lab;
}

/**
 * The distinct valid palette colors minus the excluded ones. An exclusion that
 * would take everything is ignored (better one color than none).
 */
function usableColors(palette: readonly string[], exclude: readonly string[]): Usable[] {
  const blocked = new Set<string>();
  for (const c of exclude) {
    const k = colorKey(c);
    if (k) blocked.add(k);
  }
  const out: Usable[] = [];
  const seen = new Set<string>();
  for (const c of palette) {
    const k = colorKey(c);
    if (k === null || seen.has(k) || blocked.has(k)) continue;
    seen.add(k);
    out.push({ color: c.trim(), key: k, lab: rgbToLab(parseColor(c)!) });
  }
  if (out.length === 0 && blocked.size > 0) {
    for (const c of palette) {
      const k = colorKey(c);
      if (k === null || seen.has(k)) continue;
      seen.add(k);
      out.push({ color: c.trim(), key: k, lab: rgbToLab(parseColor(c)!) });
    }
  }
  return out;
}

/** How many distinct colors `assignColors` can hand out for this palette. */
export function countUsableColors(palette: readonly string[], exclude: readonly string[] = []): number {
  return usableColors(palette, exclude).length;
}

export interface AssignOptions {
  /** colors never assigned (e.g. the leader accent); they still count as taken for the distance rule */
  exclude?: readonly string[];
}

/**
 * Assign one color per series, deterministically, in dataset order.
 *
 *   1. an override wins (invalid overrides count as absent);
 *   2. otherwise pick the least-used usable palette color;
 *   3. ties go to the color with the largest minimum perceptual distance
 *      (CIE76 ΔE) to the colors already assigned — excluded colors included,
 *      since the leader bar wears the accent;
 *   4. remaining ties go to palette order.
 *
 * Colors are stable for a given series SET: they no longer depend on a
 * per-name hash, so adding or removing a series can reshuffle the palette.
 */
export function assignColors(
  names: readonly string[],
  palette: readonly string[],
  overrides: ReadonlyMap<string, string | undefined>,
  opts: AssignOptions = {},
): Map<string, string> {
  const pool = usableColors(palette, opts.exclude ?? []);
  if (pool.length === 0) pool.push({ color: LAST_RESORT_COLOR, key: "128,128,128", lab: rgbToLab([128, 128, 128]) });

  const cache = new Map<string, RGB | null>();
  const rgbOf = (c: string): RGB | null => {
    let v = cache.get(c);
    if (v === undefined) cache.set(c, (v = parseColor(c)));
    return v;
  };

  // colors on screen before the first series: the excluded ones (leader accent)
  const taken: Lab[] = [];
  for (const c of opts.exclude ?? []) {
    const rgb = rgbOf(c);
    if (rgb) taken.push(rgbToLab(rgb));
  }
  const used = new Map<string, number>();
  const out = new Map<string, string>();

  for (const name of names) {
    const override = overrides.get(name);
    const rgb = override == null ? null : rgbOf(override);
    if (override != null && rgb) {
      const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
      out.set(name, override.trim());
      used.set(key, (used.get(key) ?? 0) + 1);
      taken.push(rgbToLab(rgb));
      continue;
    }
    let best = -1;
    let bestUse = 0;
    let bestDist = -1;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!;
      const use = used.get(p.key) ?? 0;
      if (best !== -1 && use > bestUse) continue;
      let dist = Infinity;
      for (const t of taken) {
        const d = deltaE(p.lab, t);
        if (d < dist) dist = d;
      }
      // strict comparisons keep the earlier palette entry on exact ties
      if (best === -1 || use < bestUse || dist > bestDist) {
        best = i;
        bestUse = use;
        bestDist = dist;
      }
    }
    const p = pool[best]!;
    out.set(name, p.color);
    used.set(p.key, (used.get(p.key) ?? 0) + 1);
    taken.push(p.lab);
  }
  return out;
}

/** One series as it ends up colored: from its own override, or from the palette. */
export interface ColoredSeries {
  name: string;
  color: string;
  /** the color is the series' own (race.json `colors` or the data column), not the palette's */
  override?: boolean;
}

/**
 * One warning for the whole dataset when series still share a color. It names
 * the cause the user can act on, in that order: two of their own colors that
 * are the same color, one of their colors sitting on a color the palette gave
 * another series, or simply more series than the palette has colors.
 */
export function colorCollisionWarning(series: readonly ColoredSeries[], usable: number): string | null {
  if (series.length === 0) return null;
  // series that share a color, by color identity, each knowing where its color came from
  const groups = new Map<string, { color: string; overrides: string[]; palette: string[] }>();
  for (const s of series) {
    const key = colorKey(s.color) ?? s.color.toLowerCase();
    const group = groups.get(key) ?? { color: s.color, overrides: [], palette: [] };
    (s.override ? group.overrides : group.palette).push(s.name);
    groups.set(key, group);
  }
  const clashing = [...groups.values()].filter((g) => g.overrides.length + g.palette.length > 1);
  if (clashing.length === 0) return null;

  const share = `color collision: ${series.length} series share ${groups.size} color${groups.size === 1 ? "" : "s"}`;
  const quoted = (names: readonly string[]): string[] => names.map((n) => `'${term(n)}'`);
  /** 'A' · 'A' and 'B' · 'A', 'B' and 'C' */
  const listed = (names: readonly string[]): string => {
    const q = quoted(names);
    return q.length <= 1 ? q.join("") : q.length === 2 ? `${q[0]} and ${q[1]}` : `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
  };

  const sameOwn = clashing.find((g) => g.overrides.length > 1);
  if (sameOwn) {
    return `${share} — colors ${listed(sameOwn.overrides)} are ${sameOwn.overrides.length === 2 ? "both" : "all"} ${sameOwn.color} — give each of them a color of its own`;
  }
  const onPalette = clashing.find((g) => g.overrides.length === 1);
  if (onPalette) {
    return `${share} — ${quoted(onPalette.overrides)[0]} is set to ${onPalette.color}, the color the palette gave ${listed(onPalette.palette)} — set another color for ${quoted(onPalette.overrides)[0]}, or add colors to 'palette'`;
  }
  return `${share} (palette has ${usable} usable colors after overrides) — add colors to 'palette' or set 'colors'`;
}

/** A color between two others, `share` of the way from `a` to `b`. */
export function mixColors(a: string, b: string, share: number): string {
  const from = parseColor(a) ?? [128, 128, 128];
  const to = parseColor(b) ?? [128, 128, 128];
  return `#${from.map((v, i) => Math.round(v + (to[i]! - v) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG contrast of two colors, 1 to 21. */
export function contrast(a: string, b: string): number {
  const light = (color: string): number => {
    const [r, g, bl] = (parseColor(color) ?? [0, 0, 0]).map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * Warning for a per-series color racechart cannot use (config `colors` or the
 * data `color` column). Deliberately not "not a valid CSS color": lab(),
 * oklch(), color(), hwb() and color-mix() are valid CSS a browser draws, and
 * racechart simply does not parse them. So it says what is true, and what works.
 */
export function invalidColorWarning(color: unknown, series: string): string {
  return `color '${term(String(color)).slice(0, 40)}' for '${term(series)}' is not a color racechart understands — it falls back to the palette; use #hex, rgb(), hsl() or a CSS color name`;
}
