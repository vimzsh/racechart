/** Config fields for validation. Keep aligned with RaceConfig in types.ts. */


import type { RaceConfig } from "./types.js";

/** Configuration groups. */
export const DOC_GROUPS = ["presentation", "geometry", "extras", "video"] as const;
export type DocGroup = (typeof DOC_GROUPS)[number];

export type FieldType = "string" | "path" | "number" | "int" | "boolean" | "enum";

/** Nested structure of a container key (a field has either a scalar `type` or a `shape`, never both). */
export type Shape =
  /** fixed set of named sub-keys (background, intro, outro) */
  | { kind: "object"; fields: readonly FieldSpec[] }
  /** array of fixed-shape objects (annotations) */
  | { kind: "array"; fields: readonly FieldSpec[] }
  /** arbitrary names → fixed-shape objects */
  | { kind: "map"; fields: readonly FieldSpec[] }
  /** array of strings (palette) */
  | { kind: "array"; item: "string" }
  /** arbitrary names → strings (colors) */
  | { kind: "map"; item: "string" };

export interface FieldSpec {
  /**
   * race.json key. Nested keys are dotted ("intro.duration"); "[]" marks an
   * array item ("annotations[].label") and "<name>" a map entry.
   */
  key: string;
  /** Long CLI option without dashes. Absent = race.json-only. */
  flag?: string;
  /** Argument shown in --help; defaults by type (text / file / n / mode). */
  arg?: string;
  /** Scalar type (absent on containers). */
  type?: FieldType;
  /** The value used when the key is absent, when it is a constant (otherwise see docDefault). */
  default?: unknown;
  min?: number;
  /** `min` is exclusive (JSON Schema exclusiveMinimum). */
  exclusiveMin?: boolean;
  max?: number;
  enum?: readonly string[];
  /** A valid value for a numeric field whose default is not a constant (width, top): the example in `--flag abc` hints. */
  example?: number;
  /** Nested structure (absent on scalars). */
  shape?: Shape;
  /** Sub-key that must be present (only inside a shape). */
  required?: boolean;
  /** One-line meaning: --help, the schema and the docs. */
  description: string;
  /** --help wording for the flag when it means more than its key does (--intro is the scene; intro.duration is its seconds). */
  help?: string;
  /** Docs-only detail (examples, edge cases); appended to `description` in docs/config-reference.md. */
  more?: string;
  /** Default for help/docs when `default` cannot express it (derived, theme-dependent, ...). */
  docDefault?: string;
  /** Value syntax checked at config time: "date" = anything parseDate accepts. */
  format?: "date";
  /** Commands that use the key (absent = all). */
  scope?: "video" | "image";
  /** docs/config-reference.md table the key is listed in. */
  doc: DocGroup;
  /** Error "why" for a wrong type or an out-of-range value; "${v}" is the offending value. */
  invalid: string;
  /** Same, for a bad item of an array/map (non-object item, missing required sub-key). */
  itemInvalid?: string;
  /** Error hint: the exact fix (enums default to "Available: <values>"). */
  hint?: string;
}

export const DEFAULT_THEME = "neutral";

export const SIZE_PRESETS: Record<string, [number, number]> = {
  "16:9": [1600, 900],
  "9:16": [1080, 1920],
  "1:1": [1200, 1200],
  "4:5": [1080, 1350],
};

const str = (example: string) => ({ invalid: "must be a string", hint: `e.g. ${example}` });
const bool = (example: string) => ({ invalid: "must be true or false", hint: `e.g. ${example}` });

export const FIELDS = [
  // ── presentation ─────────────────────────────────────────────────────────
  {
    key: "title", flag: "title", type: "string", doc: "presentation",
    description: "big title text",
    more: 'falls back to the data file name humanized: `"big_tech.csv"` → "Big Tech"',
    docDefault: "filename humanized",
    ...str('"title": "Big Tech Revenue"'),
  },
  {
    key: "eyebrow", flag: "eyebrow", type: "string", doc: "presentation",
    description: "small mono line above the title",
    more: "typically a short unit or source line",
    docDefault: "—",
    ...str('"eyebrow": "Examples / 2024"'),
  },
  {
    key: "source", flag: "source", type: "string", doc: "presentation",
    description: "small mono line bottom-left",
    more: "the data credit",
    docDefault: "—",
    ...str('"source": "data: example.com"'),
  },
  {
    key: "theme", flag: "theme", arg: "name", type: "string", default: DEFAULT_THEME, doc: "presentation",
    description: "theme name",
    help: "theme name (see themes/index.txt)",
    more: "Built-in themes: `neutral` (light default), `midnight` (dark).",
    ...str('"theme": "midnight"'),
  },
  {
    key: "colors", doc: "presentation",
    shape: { kind: "map", item: "string" },
    description: "per-series color override",
    more: '`{"Google": "#4285f4"}`',
    docDefault: "auto palette",
    invalid: "must be an object mapping series name to color",
    hint: 'e.g. {"Google": "#4285f4"}',
  },
  {
    key: "highlight", flag: "highlight", type: "string", arg: "names", doc: "presentation",
    description: "series to stand out in the accent color",
    more: "one name or several separated by commas; every other bar turns neutral, except those with a color in `colors`",
    docDefault: "—",
    ...str('"highlight": "Series A"'),
  },
  {
    key: "palette", doc: "presentation",
    shape: { kind: "array", item: "string" },
    description: "hex colors for auto-assignment",
    more: "dataset order, collision-free while colors last: stable for a set of series, not per name",
    docDefault: "theme's",
    invalid: "must be an array of color strings",
    hint: 'e.g. ["#4285f4", "#ea4335"]',
  },
  {
    key: "valueFormat", flag: "value-format", type: "enum", default: "compact", doc: "presentation",
    enum: ["compact", "number", "currency", "percent"],
    description: "value label format",
    more: "`compact` (1.2M), `number` (1,234), `currency` ($1.2M), `percent` (73.2%)",
    invalid: "'${v}' is not a format",
  },
  {
    key: "valuePrefix", flag: "value-prefix", type: "string", doc: "presentation",
    description: "text before every value label",
    more: 'e.g. `"$"`',
    docDefault: "—",
    ...str('"valuePrefix": "$"'),
  },
  {
    key: "valueSuffix", flag: "value-suffix", type: "string", doc: "presentation",
    description: "text after every value label",
    more: 'e.g. `" pts"`',
    docDefault: "—",
    ...str('"valueSuffix": " pts"'),
  },
  {
    key: "gridlines", flag: "gridlines", type: "boolean", doc: "presentation",
    description: "value grid on the bar area",
    docDefault: "theme default",
    ...bool('"gridlines": true'),
  },
  {
    key: "counter", flag: "counter", type: "enum", default: "auto", doc: "presentation",
    enum: ["auto", "off"],
    description: 'the "Day 33/355" corner counter',
    more: "`off` hides it",
    invalid: "'${v}' is not valid",
  },

  // ── geometry & timing ────────────────────────────────────────────────────
  {
    key: "size", flag: "size", arg: "preset", type: "enum", default: "16:9", doc: "geometry",
    enum: Object.keys(SIZE_PRESETS),
    description: "canvas preset",
    more: "`16:9` (1600×900), `9:16` (1080×1920 vertical), `1:1` (1200×1200), `4:5` (1080×1350)",
    invalid: "'${v}' is not a preset",
  },
  {
    key: "width", flag: "width", arg: "px", type: "int", min: 16, max: 8192, example: 1600, doc: "geometry",
    description: "explicit canvas width",
    more: "with `height`, overrides `size`; 16–8192 px",
    docDefault: "from size",
    invalid: "must be an integer 16-8192, got ${v}",
    hint: 'e.g. "width": 1600',
  },
  {
    key: "height", flag: "height", arg: "px", type: "int", min: 16, max: 8192, example: 900, doc: "geometry",
    description: "explicit canvas height",
    more: "with `width`, overrides `size`; 16–8192 px",
    docDefault: "from size",
    invalid: "must be an integer 16-8192, got ${v}",
    hint: 'e.g. "height": 900',
  },
  {
    key: "duration", flag: "duration", arg: "sec", type: "number", min: 0, exclusiveMin: true, default: 30, doc: "geometry",
    description: "animation length in seconds",
    more: "capped by the 20k-frame limit",
    invalid: "must be a positive number, got ${v}",
    hint: 'e.g. "duration": 30',
  },
  {
    key: "fps", flag: "fps", type: "int", min: 1, max: 120, default: 30, doc: "geometry",
    description: "frames per second",
    more: "1 to 120",
    invalid: "must be an integer 1-120, got ${v}",
    hint: 'e.g. "fps": 30',
  },
  {
    key: "top", flag: "top", type: "int", min: 1, max: 30, example: 6, doc: "geometry",
    description: "max bars shown",
    more: "1 to 30; extra series wait below the cutoff",
    docDefault: "series count, clamped to 3-6",
    invalid: "must be an integer 1-30, got ${v}",
    hint: 'e.g. "top": 6',
  },
  {
    key: "headroom", flag: "headroom", type: "number", min: 1, max: 4, default: 1, doc: "geometry",
    description: "x-axis headroom multiplier",
    more: "1 to 4; empty track right of the longest bar",
    invalid: "must be a number between 1 and 4",
    hint: 'e.g. "headroom": 1.1',
  },
  {
    key: "scale", flag: "scale", type: "enum", default: "dynamic", doc: "geometry",
    enum: ["dynamic", "fixed"],
    description: "x-axis scaling",
    more: "`fixed` pins the axis to the global max, so bars show relative growth honestly",
    invalid: "'${v}' is not valid",
  },
  {
    key: "interpolate", flag: "interpolate", type: "enum", default: "linear", doc: "geometry",
    enum: ["linear", "step", "smooth"],
    description: "interpolation between data steps",
    more: "`step` (values jump at steps), `smooth` (Catmull-Rom, clamped ≥ 0)",
    invalid: "'${v}' is not a mode",
  },
  {
    key: "cumulative", flag: "cumulative", type: "boolean", default: false, doc: "geometry",
    description: "running totals instead of per-period values",
    more: '"total revenue to date" from monthly data',
    ...bool('"cumulative": true'),
  },

  // ── data-ish extras ──────────────────────────────────────────────────────
  {
    key: "annotations", doc: "extras",
    shape: {
      kind: "array",
      fields: [
        {
          key: "date", type: "string", required: true, format: "date", doc: "extras",
          description: "when the callout appears",
          more: "any accepted date format",
          ...str('"date": "2025-08-07"'),
        },
        {
          key: "label", type: "string", required: true, doc: "extras",
          description: "callout text",
          ...str('"label": "Launch"'),
        },
      ],
    },
    description: "event callouts",
    more: 'mono lines shown once their date passes, e.g. `[{"date": "2025-08-07", "label": "Launch"}]`',
    docDefault: "—",
    invalid: "must be an array",
    itemInvalid: "entries need string date and label",
    hint: '[{"date": "2025-08-07", "label": "Launch"}]',
  },

  // ── video only ───────────────────────────────────────────────────────────
  {
    key: "intro", scope: "video", doc: "video",
    shape: {
      kind: "object",
      fields: [
        {
          key: "duration", flag: "intro", arg: "sec", type: "number", min: 1, max: 30, default: 3, doc: "video",
          description: "how long the card stays up, in seconds",
          help: "video: title card before the race (text: race.json intro.*)",
          invalid: "must be a number between 1 and 30 seconds",
          hint: 'e.g. "duration": 3',
        },
        {
          key: "title", type: "string", doc: "video",
          description: "card title",
          docDefault: "race `title`",
          ...str('"title": "Big Tech Revenue"'),
        },
        {
          key: "subtitle", type: "string", doc: "video",
          description: "card subtitle",
          docDefault: "race `eyebrow`",
          ...str('"subtitle": "annual revenue, $B"'),
        },
      ],
    },
    description: "title card before the race",
    docDefault: "—",
    invalid: "must be an object",
    hint: '{"duration": 3, "title": "...", "subtitle": "..."}',
  },
  {
    key: "outro", scope: "video", doc: "video",
    shape: {
      kind: "object",
      fields: [
        {
          key: "duration", flag: "outro", arg: "sec", type: "number", min: 1, max: 30, default: 3, doc: "video",
          description: "how long the card stays up, in seconds",
          help: "video: end card after the race (text: race.json outro.*)",
          invalid: "must be a number between 1 and 30 seconds",
          hint: 'e.g. "duration": 3',
        },
        {
          key: "title", type: "string", doc: "video",
          description: "card title",
          docDefault: "race `title`",
          ...str('"title": "Big Tech Revenue"'),
        },
        {
          key: "subtitle", type: "string", doc: "video",
          description: "card subtitle",
          docDefault: 'race `source`, then "Thanks for watching"',
          ...str('"subtitle": "data: stockanalysis.com"'),
        },
      ],
    },
    description: "end card after the race",
    docDefault: "—",
    invalid: "must be an object",
    hint: '{"duration": 3, "title": "...", "subtitle": "..."}',
  },
  {
    key: "compositionId", type: "string", default: "race", scope: "video", doc: "video",
    description: "composition id",
    more: "sanitized to `[A-Za-z0-9_-]`",
    ...str('"compositionId": "race"'),
  },
  {
    key: "hold", flag: "hold", arg: "sec", type: "number", min: 0, max: 30, default: 1, scope: "video", doc: "video",
    description: "seconds the final frame stays on screen after the race",
    more: "0 to 30; the last frame always gets its own frame interval before the hold, so it is never cut off",
    invalid: "must be a number between 0 and 30 seconds",
    hint: 'e.g. "hold": 1',
  },
] as const satisfies readonly FieldSpec[];

// Compile-time: the root of the table is exactly `keyof RaceConfig`.
type TableKeys = (typeof FIELDS)[number]["key"];
type MissingFromTable = Exclude<keyof RaceConfig, TableKeys>;
type UnknownInTable = Exclude<TableKeys, keyof RaceConfig>;
const _raceConfigIsFullyDescribed: [MissingFromTable, UnknownInTable] extends [never, never] ? true : never = true;
void _raceConfigIsFullyDescribed;

/** Key path of a sub-field inside its container ("intro.duration", "annotations[].label", "<name>"). */
function childPath(parent: string, shape: Shape, key: string): string {
  switch (shape.kind) {
    case "object":
      return `${parent}.${key}`;
    case "array":
      return `${parent}[].${key}`;
    default:
      return `${parent}.<name>.${key}`;
  }
}

function walk(fields: readonly FieldSpec[], parent?: { path: string; shape: Shape }): [path: string, field: FieldSpec][] {
  const out: [string, FieldSpec][] = [];
  for (const f of fields) {
    const path = parent ? childPath(parent.path, parent.shape, f.key) : f.key;
    out.push([path, f]);
    if (f.shape && "fields" in f.shape) out.push(...walk(f.shape.fields, { path, shape: f.shape }));
  }
  return out;
}

/** Every field with its full key path, containers included, depth-first in table order. */
export function fieldPaths(fields: readonly FieldSpec[] = FIELDS): [path: string, field: FieldSpec][] {
  return walk(fields);
}

/** Every field, containers included, depth-first in table order. */
export function walkFields(fields: readonly FieldSpec[] = FIELDS): FieldSpec[] {
  return fieldPaths(fields).map(([, f]) => f);
}

/** Key paths an object/array-item/map-entry may contain, in table order. */
export function validKeys(fields: readonly FieldSpec[]): string[] {
  return fields.map((f) => f.key);
}

// ---------- what a valid value is (the validator, the table self-check and the tests share this) ----------

export function inRange(f: FieldSpec, v: number): boolean {
  const above = f.min === undefined || (f.exclusiveMin ? v > f.min : v >= f.min);
  return above && (f.max === undefined || v <= f.max);
}

/** The JavaScript type a field needs: a string, a boolean, or a finite number (int fields check integer-ness in scalarOk). */
export function rightType(f: FieldSpec, v: unknown): boolean {
  switch (f.type) {
    case "string":
    case "path":
    case "enum":
      return typeof v === "string";
    case "boolean":
      return typeof v === "boolean";
    case "number":
    case "int":
      return typeof v === "number" && Number.isFinite(v);
    default:
      return false;
  }
}

/** Type + range check of one scalar value against its spec. */
export function scalarOk(f: FieldSpec, v: unknown): boolean {
  if (!rightType(f, v)) return false;
  switch (f.type) {
    case "enum":
      return (f.enum as readonly string[] | undefined)?.includes(v as string) === true;
    case "number":
    case "int":
      return (f.type !== "int" || Number.isInteger(v)) && inRange(f, v as number);
    default:
      return true;
  }
}

// ---------- "did you mean" ----------

/**
 * Suggestions are for typos, so they ignore case. A name of SUGGEST_MIN_LENGTH..SUGGEST_MAX_LENGTH
 * characters gets its closest match at most MAX_SUGGEST_DISTANCE edits away; anything within two
 * edits of a one-to-three-character name is junk ("o", "up"), so a short name is only suggested
 * when it is a real key spelled with the wrong case; a long one is not a typo — and must not
 * cost a Levenshtein pass.
 */
export const SUGGEST_MIN_LENGTH = 4;
export const SUGGEST_MAX_LENGTH = 40;
export const MAX_SUGGEST_DISTANCE = 2;

/** Levenshtein distance; with `swaps`, two adjacent characters that traded places ("titel") count as one edit. */
function editDistance(a: string, b: string, swaps = false): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let prev2: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (swaps && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j]!, prev2[j - 2]! + 1);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length]!;
}

/** [candidate, distance] of the candidate nearest to `key`, ignoring case (the first one wins ties). */
function nearest(key: string, candidates: readonly string[], swaps = false): [string, number] | undefined {
  const lower = key.toLowerCase();
  let best: [string, number] | undefined;
  for (const c of candidates) {
    const d = editDistance(lower, c.toLowerCase(), swaps);
    if (best === undefined || d < best[1]) best = [c, d];
  }
  return best;
}

/** The closest race.json key at most MAX_SUGGEST_DISTANCE edits away (the first one wins ties); undefined when `key` is not a plausible typo. */
export function closest(key: string, candidates: readonly string[]): string | undefined {
  if (key.length > SUGGEST_MAX_LENGTH) return undefined;
  const hit = nearest(key, candidates);
  // a name too short for a distance-2 match (limit 0) is only suggested when it is a real key in the wrong case
  return hit && hit[1] <= (key.length >= SUGGEST_MIN_LENGTH ? MAX_SUGGEST_DISTANCE : 0) ? hit[0] : undefined;
}

/**
 * The same for command options (cli.ts), tighter: every option name is short, so four-letter junk
 * lies within two edits of one of them ("nope" → top, "sort" → port). A typed name needs
 * FLAG_SUGGEST_MIN_LENGTH characters and one edit — or two once it has FLAG_SUGGEST_TWO_EDITS_LENGTH.
 */
export const FLAG_SUGGEST_MIN_LENGTH = 5;
export const FLAG_SUGGEST_TWO_EDITS_LENGTH = 6;

/** The registered option a mistyped flag most looks like, or undefined when the name is too short, too long or too far from any. */
export function closestOption(typed: string, candidates: readonly string[]): string | undefined {
  if (typed.length < FLAG_SUGGEST_MIN_LENGTH || typed.length > SUGGEST_MAX_LENGTH) return undefined;
  const hit = nearest(typed, candidates, true);
  if (hit === undefined) return undefined;
  return hit[1] <= 1 || (hit[1] <= MAX_SUGGEST_DISTANCE && typed.length >= FLAG_SUGGEST_TWO_EDITS_LENGTH) ? hit[0] : undefined;
}

/** Help argument placeholder by scalar type (booleans take none; a field's `arg` overrides). */
const ARGS: Record<FieldType, string> = { string: "text", path: "file", number: "n", int: "n", boolean: "", enum: "mode" };
const NO_DEFAULT = "—";

const plain = (s: string): string => s.replace(/`/g, "");
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The default as stated in --help and the schema; "" when there is nothing constant to state. */
function statedDefault(f: FieldSpec): string {
  if (f.default !== undefined) return typeof f.default === "boolean" ? (f.default ? "on" : "off") : String(f.default);
  return f.docDefault && f.docDefault !== NO_DEFAULT ? plain(f.docDefault) : "";
}

/** The fix stated by an error message for `f`. */
export function fieldHint(f: FieldSpec): string {
  return f.hint ?? `Available: ${f.enum?.join(", ")}`;
}

// ---------- CLI ----------

/** The valid range as --help states it: "1-120", "> 0", "<= 30"; "" when unbounded. */
function rangeText(f: FieldSpec): string {
  if (f.min === undefined && f.max === undefined) return "";
  if (f.max === undefined) return `${f.exclusiveMin ? ">" : ">="} ${f.min}`;
  if (f.min === undefined) return `<= ${f.max}`;
  return `${f.min}-${f.max}`;
}

export interface FlagHelp {
  flag: string;
  /** left column of the help line, e.g. "--value-format <mode>" */
  usage: string;
  /** right column: description incl. range and default */
  text: string;
}

/** Help lines for every flagged field, in table order. */
export function flagHelp(): FlagHelp[] {
  return walkFields().flatMap((f) => {
    if (!f.flag) return [];
    const bool = f.type === "boolean";
    let text = f.help ?? f.description;
    if (f.enum) text += `: ${f.enum.join(" | ")}`;
    if (bool) text += `; --no-${f.flag} turns it off`;
    const d = statedDefault(f);
    const meta = [rangeText(f), d ? `default: ${d}` : ""].filter(Boolean).join(", ");
    if (meta) text += ` (${meta})`;
    return [{ flag: f.flag, usage: bool ? `--${f.flag}` : `--${f.flag} <${f.arg ?? ARGS[f.type ?? "string"]}>`, text }];
  });
}

/** util.parseArgs option entries for every flagged field; booleans also get `--no-<flag>`. */
export function flagOptions(): Record<string, { type: "string" | "boolean" }> {
  const out: Record<string, { type: "string" | "boolean" }> = {};
  for (const f of walkFields()) {
    if (!f.flag) continue;
    if (f.type === "boolean") {
      out[f.flag] = { type: "boolean" };
      out[`no-${f.flag}`] = { type: "boolean" };
    } else {
      // numbers stay strings here: cli.ts converts them so `--fps abc` gets its own message
      out[f.flag] = { type: "string" };
    }
  }
  return out;
}

// ---------- JSON Schema (draft-07) ----------

function schemaDescription(f: FieldSpec): string {
  const d = statedDefault(f);
  const scope = f.scope === "video" ? " (video only)" : "";
  return `${f.description}${d ? ` (default: ${d})` : ""}${scope}`;
}

/**
 * draft-07 has no `nullable`: an optional key lists "null" among its types
 * (or enum values) because the CLI reads null as "unset" — the schema must
 * accept every config the CLI accepts.
 */
function nullable(node: Record<string, unknown>): Record<string, unknown> {
  if (typeof node.type === "string") return { ...node, type: [node.type, "null"] };
  if (Array.isArray(node.enum)) return { ...node, enum: [...node.enum, null] };
  return node;
}

function objectSchema(fields: readonly FieldSpec[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const f of fields) {
    properties[f.key] = f.required ? schemaOf(f) : nullable(schemaOf(f));
    if (f.required) required.push(f.key);
  }
  return { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false };
}

function schemaOf(f: FieldSpec): Record<string, unknown> {
  const description = schemaDescription(f);
  const shape = f.shape;
  if (shape) {
    // what one array item / map entry looks like: a plain string or a fixed-shape object
    const entry = (): Record<string, unknown> =>
      "item" in shape ? { type: shape.item } : { type: "object", ...objectSchema(shape.fields) };
    switch (shape.kind) {
      case "object":
        return { ...objectSchema(shape.fields), description };
      case "array":
        return { type: "array", items: entry(), description };
      case "map":
        return { type: "object", additionalProperties: entry(), description };
    }
  }
  const out: Record<string, unknown> = {};
  switch (f.type) {
    case "int":
      out.type = "integer";
      break;
    case "number":
      out.type = "number";
      break;
    case "boolean":
      out.type = "boolean";
      break;
    case "enum":
      out.enum = [...(f.enum ?? [])];
      break;
    default:
      out.type = "string";
  }
  if (f.min !== undefined) {
    if (f.exclusiveMin) out.exclusiveMinimum = f.min;
    else out.minimum = f.min;
  }
  if (f.max !== undefined) out.maximum = f.max;
  if (f.default !== undefined) out.default = f.default;
  out.description = description;
  return out;
}

/** JSON Schema (draft-07) for race.json. */
export function jsonSchema(): Record<string, unknown> {
  const root = objectSchema(FIELDS);
  const { type, properties, required, additionalProperties } = root;
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "racechart config",
    type,
    // an editor may reference this schema from the file it checks; racechart ignores the key
    properties: { $schema: { type: "string", description: "reference to this schema for editors (ignored by racechart)" }, ...(properties as Record<string, unknown>) },
    ...(required ? { required } : {}),
    additionalProperties,
  };
}

// ---------- docs/config-reference.md ----------

function docDefault(f: FieldSpec): string {
  if (f.required) return "required";
  if (f.docDefault !== undefined) return f.docDefault;
  if (f.default === undefined) return NO_DEFAULT;
  return `\`${String(f.default)}\``;
}

/** One markdown table (columns: Key | Default | What) for a docs/config-reference.md section; nested keys by full path. */
export function docTable(group: DocGroup): string {
  const rows = ["| Key | Default | What |", "|---|---|---|"];
  for (const [path, f] of fieldPaths()) {
    if (f.doc !== group) continue;
    rows.push(`| \`${path}\` | ${docDefault(f)} | ${cap(f.description)}${f.more ? ` — ${f.more}` : ""} |`);
  }
  return rows.join("\n");
}

// ---------- table self-check (authoring mistakes fail at import time) ----------

/** Every rule a well-formed table obeys; runs on FIELDS when this module loads. Exported so tests can feed it mutated tables. */
export function assertTableInvariants(fields: readonly FieldSpec[] = FIELDS): void {
  const paths = new Set<string>();
  const flags = new Set<string>();
  for (const [path, f] of fieldPaths(fields)) {
    if (paths.has(path)) throw new Error(`fields.ts: duplicate key '${path}'`);
    paths.add(path);
    if (f.flag) {
      if (!/^[a-z][a-z0-9-]*$/.test(f.flag)) throw new Error(`fields.ts: flag '--${f.flag}' must be kebab-case`);
      if (f.flag.startsWith("no-")) throw new Error(`fields.ts: flag '--${f.flag}' must not start with 'no-': that prefix turns a boolean off`);
      if (flags.has(f.flag)) throw new Error(`fields.ts: flag '--${f.flag}' used twice`);
      flags.add(f.flag);
      if (/[\[<]/.test(path)) throw new Error(`fields.ts: '--${f.flag}' needs a settable key path, got '${path}'`);
    }
    if (f.default !== undefined && f.docDefault !== undefined) {
      throw new Error(`fields.ts: '${f.key}' states both default and docDefault; a default has exactly one home`);
    }
    if (f.shape) {
      if (f.type) throw new Error(`fields.ts: '${f.key}' has both type and shape`);
      if (!("fields" in f.shape || "item" in f.shape)) throw new Error(`fields.ts: '${f.key}' shape needs fields or item`);
    } else {
      if (!f.type) throw new Error(`fields.ts: '${f.key}' needs a type or a shape`);
      if (f.type === "enum" && !f.enum?.length) throw new Error(`fields.ts: enum '${f.key}' needs enum values`);
      if ((f.type === "number" || f.type === "int") && f.min === undefined && f.max === undefined) {
        throw new Error(`fields.ts: '${f.key}' needs a min or a max (validated ranges are bounded)`);
      }
      if (f.min !== undefined && f.max !== undefined && f.min > f.max) throw new Error(`fields.ts: '${f.key}' has min > max`);
      // a default or an example that the validator would reject is a lie in --help, the schema and the docs
      if (f.default !== undefined && !scalarOk(f, f.default)) throw new Error(`fields.ts: default of '${f.key}' is not a valid value: ${JSON.stringify(f.default)}`);
      if (f.example !== undefined && !scalarOk(f, f.example)) throw new Error(`fields.ts: example of '${f.key}' is not a valid value: ${f.example}`);
      if (f.format && f.type !== "string") throw new Error(`fields.ts: format '${f.key}' needs type "string"`);
    }
    if (!f.description || !f.invalid || (f.type !== "enum" && !f.hint)) {
      throw new Error(`fields.ts: '${f.key}' needs description, invalid and hint`);
    }
  }
}

assertTableInvariants();
