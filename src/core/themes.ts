import { readFileSync, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { RaceError, term } from "./errors.js";
import { echo } from "./config.js";
import { closest } from "./fields.js";

export interface Theme {
  name: string;
  colors: { bg: string; fg: string; muted: string; faint: string; dim: string };
  palette: string[];
  fontSans: string;
  fontMono: string;
  titleWeight: number;
  barRadius: number; // px at 1000 px canvas width, scales with it
  dateWeight: number;
  /** Color of the date (falls back to `accent`, then to `colors.fg`). */
  dateColor?: string;
  /** Primary accent. Used for kicker text and, with leaderAccent, the leading bar. */
  accent?: string;
  /** Paint the current leader (rank 0) with `accent` every frame. */
  leaderAccent?: boolean;
  /** Segmented audio meter treatment for race bars. */
  meter?: boolean;
  /** Display font stack for the title + date counter (falls back to fontSans). */
  fontDisplay?: string;
  /** Letter spacing of headlines and big numbers in em; smaller text gets half of it. */
  tracking?: number;
  showRanks: boolean;
  showGridlines: boolean;
  /** Fonts to embed as data-URI @font-face so renders are self-contained offline. Paths relative to the theme file's directory. */
  fontFiles?: { family: string; file: string; weight?: number }[];
}

const FALLBACK: Theme = {
  name: "neutral",
  colors: { bg: "#faf8f2", fg: "#191817", muted: "#6f6a61", faint: "#e7e1d3", dim: "#45413b" },
  palette: ["#b3541e", "#3f5e78", "#7a8b3c", "#8c3b4a", "#a8823c", "#5b7a8c", "#6d5a7e", "#946a3c", "#5a6b52", "#4e4a45"],
  accent: "#b3541e",
  fontSans: "'Geist', 'Poppins', sans-serif",
  fontMono: "'Geist', 'Poppins', sans-serif",
  fontDisplay: "'Geist', 'Poppins', sans-serif",
  fontFiles: [
    { family: "Geist", file: "fonts/Geist-600.ttf", weight: 600 },
    { family: "Geist", file: "fonts/Geist-700.ttf", weight: 700 },
    { family: "Poppins", file: "fonts/Poppins-Medium.ttf", weight: 500 },
    { family: "Poppins", file: "fonts/Poppins-Bold.ttf", weight: 700 },
  ],
  titleWeight: 700,
  barRadius: 4,
  dateWeight: 700,
  showRanks: true,
  showGridlines: false,
};

/** No retired built-in names are carried over: an unknown theme is an error. */

/** What a theme that brings fonts of its own gets for the stacks it leaves out. */
const SYSTEM_FONTS = {
  fontSans: "Inter, 'SF Pro Display', -apple-system, 'Segoe UI', system-ui, 'Helvetica Neue', Arial, sans-serif",
  fontMono: "'JetBrains Mono', 'Geist Mono', 'SF Mono', ui-monospace, Menlo, Consolas, monospace",
  fontDisplay: undefined,
  fontFiles: undefined,
};

// ---------- where a theme lives ----------

/** A theme is named by its file: `themes/<name>.json`, so the name is a file-safe slug. */
export const THEME_NAME = /^[A-Za-z0-9_-]+$/;

/** Project-local themes: ./themes/ relative to the working directory — the same rule race.json follows. */
export const localThemesDir = (): string => join(process.cwd(), "themes");

/** True when ./themes is the package's own themes/ directory (working inside the racechart repo): its files are the built-ins. */
const isShippedDir = (): boolean => {
  try {
    return realpathSync(localThemesDir()) === realpathSync(join(packageRoot(), "themes"));
  } catch {
    return false;
  }
};

/**
 * The file a theme is read from: ./themes/<name>.json first (it overrides a
 * built-in of the same name), then the package's themes/. undefined when neither exists.
 */
export function themeFile(name: string): { path: string; local: boolean } | undefined {
  const local = join(localThemesDir(), `${name}.json`);
  if (!isShippedDir() && existsSync(local)) return { path: local, local: true };
  const builtin = join(packageRoot(), "themes", `${name}.json`);
  return existsSync(builtin) ? { path: builtin, local: false } : undefined;
}

/** True when ./themes/<name>.json exists in the working directory. */
export function isLocalTheme(name: string): boolean {
  return THEME_NAME.test(name) && themeFile(name)?.local === true;
}

/**
 * The theme names in themes/index.txt, one per line. Each line is trimmed and
 * blank ones are dropped, so the list is the same on a checkout with CRLF line
 * endings — where the "\r" used to stay attached to every name, and every
 * built-in theme failed the name rule with "invalid theme name".
 */
export function parseThemeIndex(text: string): string[] {
  return text.split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);
}

/** Built-in themes, in themes/index.txt order. */
export function builtinThemeNames(): string[] {
  try {
    return parseThemeIndex(readFileSync(join(packageRoot(), "themes", "index.txt"), "utf8"));
  } catch {
    return ["neutral"];
  }
}

/** Themes in ./themes/, sorted; a file whose stem is not a valid theme name is ignored. */
export function localThemeNames(): string[] {
  if (isShippedDir()) return [];
  let files: string[];
  try {
    files = readdirSync(localThemesDir());
  } catch {
    return []; // no ./themes directory: nothing local
  }
  return files
    .filter((f) => f.endsWith(".json") && THEME_NAME.test(f.slice(0, -5)))
    .map((f) => f.slice(0, -5))
    .sort();
}

/** Every theme `--theme` can select: the built-ins in index order, then the local ones that are not overrides. */
export function themeNames(): string[] {
  const builtins = builtinThemeNames();
  return [...builtins, ...localThemeNames().filter((n) => !builtins.includes(n))];
}

// ---------- loading (strict, like race.json) ----------

type ThemeValueKind = "string" | "number" | "boolean" | "colors" | "palette" | "fontFiles";

/**
 * Every theme key with the shape its value must have: the "Valid theme keys"
 * list and the type check come from this one table.
 */
const THEME_KEYS = {
  name: "string",
  colors: "colors",
  palette: "palette",
  fontSans: "string",
  fontMono: "string",
  titleWeight: "number",
  barRadius: "number",
  dateWeight: "number",
  dateColor: "string",
  showRanks: "boolean",
  showGridlines: "boolean",
  accent: "string",
  leaderAccent: "boolean",
  meter: "boolean",
  fontDisplay: "string",
  fontFiles: "fontFiles",
  tracking: "number",
} as const satisfies Record<string, ThemeValueKind>;

// Compile-time: the table is exactly `keyof Theme`.
type MissingFromTable = Exclude<keyof Theme, keyof typeof THEME_KEYS>;
type UnknownInTable = Exclude<keyof typeof THEME_KEYS, keyof Theme>;
const _themeIsFullyDescribed: [MissingFromTable, UnknownInTable] extends [never, never] ? true : never = true;
void _themeIsFullyDescribed;

const THEME_KEY_LIST = Object.keys(THEME_KEYS);
const COLOR_KEYS = ["bg", "fg", "muted", "faint", "dim"];
const FONT_ENTRY_KEYS = ["family", "file", "weight"];
const COLOR_EXAMPLE = '"colors": {"bg": "#faf8f2", "fg": "#191817", "muted": "#6f6a61", "faint": "#e7e1d3", "dim": "#45413b"}';
const FONT_ENTRY_EXAMPLE = '{"family": "Inter", "file": "Inter-Bold.ttf", "weight": 700}';
/** A valid value for a key, for the hint of a wrong type or range: by key, else by kind. */
const EXAMPLES: Record<string, unknown> = {
  name: "acme",
  dateColor: "#4f8ff7",
  accent: "#3e7d4e",
  tracking: -0.045,
  fontSans: "Inter, system-ui, sans-serif",
  fontMono: "'JetBrains Mono', ui-monospace, monospace",
  fontDisplay: "'Poppins', sans-serif",
  barRadius: 10,
  titleWeight: 800,
  dateWeight: 800,
  string: "#0a0a0a",
  number: 800,
  boolean: true,
};

/**
 * What a numeric token may be: [min, max], inclusive. A value outside is a typo
 * or a misunderstanding, never a look: a barRadius of -5 removes every bar,
 * and all of it used to render, exit 0.
 */
const RANGES = {
  barRadius: [0, 200],
  titleWeight: [100, 900],
  dateWeight: [100, 900],
  tracking: [-0.1, 0.1],
} as const satisfies Record<string, readonly [number, number]>;
/** The same table, typed for a lookup by any key name (the one above keeps its literal keys for the check below). */
const RANGE_OF: Record<string, readonly [number, number]> = RANGES;
/** The range of fontFiles[].weight (a fontFiles entry is not a top-level key, so it is not in RANGES). */
const FONT_WEIGHT: readonly [number, number] = [100, 900];

// Compile-time: every numeric key of the theme has a range.
type NumericKeys = { [K in keyof Theme]-?: NonNullable<Theme[K]> extends number ? K : never }[keyof Theme];
const _everyNumberHasARange: [Exclude<NumericKeys, undefined>] extends [keyof typeof RANGES] ? true : never = true;
void _everyNumberHasARange;

const between = ([min, max]: readonly [number, number]): string => `a number between ${min} and ${max}`;

/** The color tokens that are not inside `colors` or `palette`. */
const COLOR_TOKENS = new Set(["dateColor", "accent"]);
const COLOR_FORMS = "#hex, rgb(), hsl() or a CSS color name";

/**
 * A coarse pre-check that a string is meant as a CSS color: #rgb/#rgba/#rrggbb/
 * #rrggbbaa, rgb()/rgba()/hsl()/hsla() with numeric arguments, or a CSS color
 * name — in any letter case, as CSS reads its keywords (White, ALICEBLUE and
 * rebeccapurple are one color each). This is NOT the parser the build uses
 * (src/core/colors.ts): it only catches "not-a-color",
 * url(…) and markup before they reach the canvas as a fillStyle the canvas
 * would silently ignore.
 */
function isPlausibleColor(s: string): boolean {
  return (
    /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(s) ||
    /^rgba?\([\d\s,.%/+-]+\)$/i.test(s) ||
    /^hsla?\([\d\s,.%/a-z+-]+\)$/i.test(s) || // the hue may carry a unit: deg, grad, rad, turn
    /^[a-z]{3,20}$/i.test(s)
  );
}

/** The keys whose text is a font stack (it goes into the embedded data and the canvas's ctx.font). */
const FONT_STACKS = new Set(["fontSans", "fontMono", "fontDisplay"]);
/** What must never reach the generated page: "<" and ">" open markup, a control character can hide one. */
const MARKUP = /[<>\u0000-\u001f\u007f]/;
/**
 * A font family name, which is written inside quotes in an @font-face rule of
 * the page's <style>. A quote, brace, semicolon or backslash in it could end
 * that rule early and add CSS of the theme's own (an external url(), for one),
 * so it is letters, digits, spaces, "-", "_" and "." and nothing else.
 */
const PLAIN_FAMILY = /^[\p{L}\p{N} ._\-]+$/u;

/** A control character as an error names it: U+001B, never the character itself. */
const codePoint = (c: string): string => `U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * A font stack — what fontSans, fontMono and fontDisplay hold: families
 * separated by commas, each a plain name (PLAIN_FAMILY) or that name in single
 * or double quotes, as in Inter, 'SF Pro Display', system-ui. The video
 * composition writes the stack into the page's <style> and the runtime into
 * ctx.font, so a ";", a brace or a backslash in it could end the declaration
 * and add CSS of the theme's own. Returns the first family that is not a plain
 * (or quoted) name, or null when the whole stack is well-formed.
 */
function offendingFamily(stack: string): string | null {
  for (const item of stack.split(",")) {
    const family = item.trim();
    const quoted = /^(['"])(.*)\1$/.exec(family);
    const name = quoted === null ? family : quoted[2]!;
    if (!PLAIN_FAMILY.test(name)) return family;
  }
  return null;
}

/** Fail when `text` carries markup or a control character, naming the first one found. */
function noMarkup(text: string, where: string, fail: Fail, hint: string): void {
  const found = MARKUP.exec(text)?.[0];
  if (found === undefined) return;
  const shown = found === "<" || found === ">" ? `"${found}"` : codePoint(found);
  fail(`${where} must not contain "<", ">" or a control character (found ${shown}), got ${brief(text)}`, hint);
}

/** U+0000 to U+001F and U+007F: what the terminal echo strips, and what a path must never carry. */
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Fail when a path carries a control character. The filesystem call would refuse
 * it by itself ("path must be a string … without null bytes") — with a TypeError
 * and a stack, not a named error — so it is caught before any call is made.
 */
function noControlCharacter(path: string, where: string, fail: Fail, hint: string): void {
  const found = CONTROL.exec(path)?.[0];
  if (found === undefined) return;
  fail(`${where} must not contain a control character (found ${codePoint(found)}), got ${brief(path)}`, hint);
}

/**
 * True for a path that leaves its directory: absolute — on this platform or any
 * other (a Windows drive letter, a UNC lead), so a theme reads the same everywhere —
 * or with a ".." component (either separator).
 */
const escapesDirectory = (file: string): boolean =>
  isAbsolute(file) || /^[A-Za-z]:[\\/]|^[\\/]/.test(file) || file.split(/[\\/]+/).includes("..");
const FONT_PATH_RULE = "a relative path inside the theme's directory, without \"..\"";

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A value as an error message quotes it: control characters stripped, at most 60 characters; a number JSON cannot write (1e999) is named. */
const brief = (v: unknown): string => (typeof v === "number" && !Number.isFinite(v) ? String(v) : echo(JSON.stringify(v) ?? String(v)));

/** throws `theme '<name>': <what>` with a hint that states the fix */
type Fail = (what: string, hint: string) => never;

/**
 * Check one value against its key's shape. A TOP-LEVEL null never gets here: it
 * means "not set". Inside colors, palette or fontFiles a null is an error like
 * any other wrong value — it would otherwise reach the canvas as a color or a size.
 */
function checkValue(kind: ThemeValueKind, v: unknown, key: string, fail: Fail): void {
  switch (kind) {
    case "string":
    case "number":
    case "boolean": {
      const ok = typeof v === kind && (kind !== "number" || Number.isFinite(v));
      if (!ok) {
        const need = kind === "number" ? "a finite number" : COLOR_TOKENS.has(key) ? "a color string" : `a ${kind}`;
        fail(`${key} must be ${need}, got ${brief(v)}`, `${JSON.stringify(key)}: ${JSON.stringify(EXAMPLES[key] ?? EXAMPLES[kind])}`);
      }
      // the right type can still be a value no chart can use: out of range, or not a color
      const range = key in RANGE_OF ? RANGE_OF[key] : undefined;
      if (typeof v === "number" && range && !(v >= range[0] && v <= range[1])) {
        fail(`${key} must be ${between(range)}, got ${brief(v)}`, `${JSON.stringify(key)}: ${JSON.stringify(EXAMPLES[key])}`);
      }
      if (typeof v === "string" && COLOR_TOKENS.has(key) && !isPlausibleColor(v)) {
        fail(`${key} must be a color string, got ${brief(v)}`, `${JSON.stringify(key)}: ${JSON.stringify(EXAMPLES[key])} — ${COLOR_FORMS}`);
      }
      if (typeof v === "string" && FONT_STACKS.has(key)) {
        const hint = `${JSON.stringify(key)}: ${JSON.stringify(EXAMPLES[key])}`;
        noMarkup(v, key, fail, hint);
        // markup aside, every family of the stack must be a plain (or quoted) name: the stack reaches the page's CSS
        const offending = offendingFamily(v);
        if (offending !== null) fail(`${key} is not a font stack (plain names, or quoted names, separated by commas): ${brief(offending)} is not a plain name`, hint);
      }
      return;
    }
    case "colors": {
      if (!isPlainObject(v)) fail("colors must be an object", COLOR_EXAMPLE);
      for (const k of Object.keys(v)) {
        if (!COLOR_KEYS.includes(k)) fail(`colors has an unknown key '${echo(k)}'`, `Valid colors keys: ${COLOR_KEYS.join(", ")}`);
        const c = v[k];
        if (c === null || typeof c !== "string") fail(`colors.${k} must be a color string, got ${brief(c)}`, `"${k}": "#0a0a0a"`);
        if (!isPlausibleColor(c)) fail(`colors.${k} must be a color string, got ${brief(c)}`, `"${k}": "#0a0a0a" — ${COLOR_FORMS}`);
      }
      return;
    }
    case "palette": {
      if (!Array.isArray(v)) fail(`palette must be an array of color strings, got ${brief(v)}`, '"palette": ["#d97757", "#10a37f"]');
      if (v.length === 0) fail("palette must have at least one color", '"palette": ["#d97757", "#10a37f"]');
      v.forEach((c, i) => {
        if (c === null || typeof c !== "string") fail(`palette[${i}] must be a color string, got ${brief(c)}`, '"palette": ["#d97757", "#10a37f"]');
        if (!isPlausibleColor(c)) fail(`palette[${i}] must be a color string, got ${brief(c)}`, `"palette": ["#d97757", "#10a37f"] — ${COLOR_FORMS}`);
      });
      return;
    }
    case "fontFiles": {
      if (!Array.isArray(v)) fail(`fontFiles must be an array of { family, file, weight? } objects, got ${brief(v)}`, `"fontFiles": [${FONT_ENTRY_EXAMPLE}]`);
      v.forEach((entry, i) => {
        if (!isPlainObject(entry)) fail(`fontFiles[${i}] must be an object`, FONT_ENTRY_EXAMPLE);
        for (const k of Object.keys(entry)) {
          if (!FONT_ENTRY_KEYS.includes(k)) fail(`fontFiles[${i}] has an unknown key '${echo(k)}'`, `Valid fontFiles entry keys: ${FONT_ENTRY_KEYS.join(", ")}`);
        }
        if (typeof entry.family !== "string") fail(`fontFiles[${i}] needs a string family`, FONT_ENTRY_EXAMPLE);
        if (typeof entry.file !== "string") fail(`fontFiles[${i}] needs a string file`, FONT_ENTRY_EXAMPLE);
        const family = entry.family;
        const file = entry.file;
        // the family is quoted inside the page's <style>; the file is read from disk
        noMarkup(family, `fontFiles[${i}].family`, fail, FONT_ENTRY_EXAMPLE);
        if (!PLAIN_FAMILY.test(family)) {
          fail(`fontFiles[${i}].family must be a plain font name (letters, digits, spaces, "-", "_", "."), got ${brief(family)}`, FONT_ENTRY_EXAMPLE);
        }
        if (escapesDirectory(file)) fail(`fontFiles[${i}].file must be ${FONT_PATH_RULE}, got ${brief(file)}`, FONT_ENTRY_EXAMPLE);
        // before any filesystem call: statSync would refuse the path with a TypeError and a stack
        noControlCharacter(file, `fontFiles[${i}].file`, fail, FONT_ENTRY_EXAMPLE);
        // weight is optional (absent = the default); a null, like any wrong value inside the entry, is not
        if (entry.weight !== undefined && (typeof entry.weight !== "number" || !Number.isFinite(entry.weight))) {
          fail(`fontFiles[${i}].weight must be a finite number, got ${brief(entry.weight)}`, FONT_ENTRY_EXAMPLE);
        }
        if (typeof entry.weight === "number" && !(entry.weight >= FONT_WEIGHT[0] && entry.weight <= FONT_WEIGHT[1])) {
          fail(`fontFiles[${i}].weight must be ${between(FONT_WEIGHT)}, got ${brief(entry.weight)}`, FONT_ENTRY_EXAMPLE);
        }
      });
      return;
    }
  }
}

/**
 * A parsed theme file as a set table of values: an object with known keys only,
 * every value of its key's shape, keys set to null left out (they mean "not set", as in race.json).
 */
function checkedTheme(raw: unknown, name: string): Partial<Theme> {
  const fail: Fail = (what, hint) => {
    throw new RaceError(`theme '${name}': ${what}`, hint);
  };
  if (!isPlainObject(raw)) fail("must be a JSON object", `Start from a copy of a built-in: copy themes/neutral.json to themes/${name}.json`);
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(raw)) {
    if (!Object.hasOwn(THEME_KEYS, key)) {
      const suggestion = closest(key, THEME_KEY_LIST);
      fail(`unknown key '${echo(key)}'${suggestion ? ` — did you mean '${suggestion}'?` : ""}`, `Valid theme keys: ${THEME_KEY_LIST.join(", ")}`);
    }
    if (v == null) continue;
    checkValue(THEME_KEYS[key as keyof typeof THEME_KEYS], v, key, fail);
    out[key] = v;
  }
  return out as Partial<Theme>;
}

/** Where the font files of the theme called <name> live: the directory of the theme file it was last loaded from. */
const fontDirs = new Map<string, string>();

/** A parsed and checked theme file. Invalid JSON is a named error that says which file. */
function readThemeFile(path: string, name: string, local: boolean): Partial<Theme> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new RaceError(
      `theme '${name}' is not valid JSON: ${term((e as Error).message)}`,
      local ? `Fix or delete ./themes/${name}.json — without it the name is a built-in again (or free for a new theme).` : "Restore the theme file from the repository or use themes/neutral.json as a starting point.",
    );
  }
  return checkedTheme(raw, name);
}

/**
 * Load a theme by name: ./themes/<name>.json (relative to the working directory)
 * first, then the package's built-ins. The file is validated — unknown keys and
 * wrong values are named. What it does not set is inherited: from the built-in
 * it is named after, when there is one (a local "neon" is an override of neon,
 * as a reader expects), otherwise from the fallback.
 */
export function loadTheme(name: string): Theme {
  if (!THEME_NAME.test(name)) {
    throw new RaceError(`invalid theme name '${name}'`, "Theme names are file-safe slugs — see themes/index.txt.");
  }
  const file = themeFile(name);
  if (!file && currentName(name) !== name) return loadTheme(currentName(name));
  if (!file) {
    throw new RaceError(`unknown theme '${name}'`, `See themes/index.txt, or put ${name}.json in ./themes.`);
  }
  const partial = readThemeFile(file.path, name, file.local);
  // a local theme named like a built-in is an override of that built-in, so what it does not set comes from there
  const base: Partial<Theme> = file.local ? (loadBuiltinTheme(currentName(name)) ?? {}) : {};
  fontDirs.set(name, dirname(file.path));
  return mergeTheme({ ...base, ...partial, colors: { ...base.colors, ...partial.colors } as Theme["colors"] }, name);
}

/** The theme that took the place of a retired one; any other name as it is. */
export const currentName = (name: string): string => name;

/** The package's own theme of that name, whatever ./themes holds: undefined when there is none. */
export function loadBuiltinTheme(name: string): Theme | undefined {
  const builtin = join(packageRoot(), "themes", `${name}.json`);
  return isAFile(builtin) ? mergeTheme(readThemeFile(builtin, name, false), name) : undefined;
}

/** Merge a (possibly partial) theme over the fallback. A theme is named by its file, so `name` wins over a `name` key. */
function mergeTheme(raw: Partial<Theme>, name: string): Theme {
  // the fallback's fonts belong together: a theme that sets one does not get the others
  const ownFonts = raw.fontSans ?? raw.fontMono ?? raw.fontDisplay ?? raw.fontFiles;
  return {
    ...FALLBACK,
    ...(ownFonts ? SYSTEM_FONTS : {}),
    ...raw,
    name,
    colors: { ...FALLBACK.colors, ...(raw.colors ?? {}) },
    palette: raw.palette && raw.palette.length > 0 ? raw.palette : FALLBACK.palette,
  };
}

export { FALLBACK as defaultTheme };

/** A font is embedded whole, as base64, in every chart. The largest one shipped is 205 KB; this leaves room for a CJK face. */
const MAX_FONT_BYTES = 20 * 1024 * 1024;

/** @font-face rules for a theme's embedded fonts (data URIs - output stays self-contained). */
export function fontFaceCSS(theme: unknown): string {
  const t = (theme ?? {}) as Partial<Theme>;
  if (!t.fontFiles || t.fontFiles.length === 0) return "";
  const rules: string[] = [];
  for (const f of t.fontFiles) {
    const file = fontFilePath(t.name, f.file);
    let b64: string;
    try {
      // looked at before it is read: a file that is not a font (a film with a .ttf name) is not loaded into memory
      const size = statSync(file).size;
      if (size > MAX_FONT_BYTES) {
        throw new RaceError(
          `theme font file is too large: ${term(f.file)} (${Math.round(size / 1024 / 1024)} MB)`,
          `A font is embedded in every chart. The limit is ${MAX_FONT_BYTES / 1024 / 1024} MB: use a subset, or a smaller font.`,
        );
      }
      b64 = readFileSync(file).toString("base64");
    } catch (e) {
      if (e instanceof RaceError) throw e;
      // exists, but will not read (permissions, a race with a delete): still a named error, never a stack trace
      throw new RaceError(`theme font file is not readable: ${term(f.file)}`, (e as Error).message);
    }
    const ext = file.split(".").pop()?.toLowerCase() ?? "ttf";
    const mime = ext === "otf" ? "font/otf" : "font/ttf";
    rules.push(
      `@font-face{font-family:'${f.family}';src:url(data:${mime};base64,${b64}) format('truetype');font-weight:${f.weight ?? 700};font-style:normal;font-display:block}`,
    );
  }
  return rules.join("\n");
}

/**
 * The font file a theme refers to. The path is relative to the directory of the
 * theme file the theme was loaded from: ./themes for a local theme, the
 * package's themes/ for a built-in. A file that is not there is looked up in the
 * package's themes/ too, so a local copy of a built-in keeps its embedded fonts.
 *
 * An absolute path or one with ".." stays out, here as well as at load time —
 * and so does a file whose REAL path leaves that directory: a theme folder
 * shared through git or cp -a can carry a symlink to anywhere, and the target's
 * bytes would be embedded as a font. A link to another file inside the
 * directory is fine. What is returned is the real path.
 */
export function fontFilePath(themeName: string | undefined, file: string): string {
  if (escapesDirectory(file)) {
    throw new RaceError(`theme font file must be ${FONT_PATH_RULE}: ${term(file)}`, "Font paths are relative to the theme file's directory.");
  }
  const control = CONTROL.exec(file)?.[0];
  if (control !== undefined) {
    throw new RaceError(`theme font file must not contain a control character (found ${codePoint(control)}): ${term(file)}`, "Font paths are relative to the theme file's directory.");
  }
  const shipped = join(packageRoot(), "themes");
  const own = fontDirs.get(themeName ?? "") ?? shipped;
  const roots = own === shipped ? [shipped] : [own, shipped];
  let last = join(own, file);
  for (const root of roots) {
    const candidate = join(root, file);
    last = candidate;
    if (isAFile(candidate)) return insideThemeDirectory(candidate, root, file);
  }
  return existingFile(last, file);
}

/**
 * The real path of a font file, when that path lies inside the real directory of
 * the theme it was found in; else a named error that shows where the link goes.
 */
function insideThemeDirectory(candidate: string, root: string, shown: string): string {
  let real: string;
  let realRoot: string;
  try {
    real = realpathSync(candidate);
    realRoot = realpathSync(root);
  } catch (e) {
    throw new RaceError(`theme font file could not be resolved: ${term(shown)} (${(e as NodeJS.ErrnoException).code ?? "error"})`, "Put the font inside the theme's directory, or point to one the package ships.");
  }
  const rel = relative(realRoot, real);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new RaceError(
      `theme font file resolves outside the theme's directory: ${term(shown)} (→ ${term(real)})`,
      "A font must be a real file inside the theme's directory (a link to another file in that directory is fine). Put the font there, or point to one the package ships.",
    );
  }
  return real;
}

/** True for a regular file a chart can read. A directory is not one; neither is a path that cannot be stat'ed (a dangling or looping link). */
const isAFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** `path` when it is a regular file (a directory of that name is not one); else a named error that shows `shown`. */
function existingFile(path: string, shown = path): string {
  if (isAFile(path)) return path;
  throw new RaceError(
    `theme font file not found: ${term(shown)}`,
    "Font paths are relative to the theme file's directory (./themes for a local theme); the fonts of a built-in theme are read from the racechart package.",
  );
}

/** Package root (works from repo dev and npm install layouts). */
export function packageRoot(): string {
  // dist/core/themes.js -> dist -> package root
  return dirname(dirname(dirname(fileURLToPath(import.meta.url))));
}
