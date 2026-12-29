import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { RaceError, isRaceError, term } from "./errors.js";
import { parseDate } from "./dates.js";
import { FIELDS, SIZE_PRESETS, closest, flagOptions, fieldHint, fieldPaths, scalarOk, validKeys, type FieldSpec } from "./fields.js";
import type { RaceConfig } from "./types.js";

/** Canvas presets; also the allowed values of the `size` field. */
export { SIZE_PRESETS };

type Unknown = Record<string, unknown>;

/** Load race.json from a directory or file path. Missing file = defaults. */
export function loadConfigFile(path?: string): { config: RaceConfig; path?: string } {
  if (!path) {
    for (const candidate of ["race.json", "racechart.json"]) {
      const p = resolve(candidate);
      if (existsSync(p)) return { config: readConfig(p), path: p };
    }
    return { config: {} };
  }
  const p = resolve(path);
  if (!existsSync(p)) throw new RaceError(`config not found: ${p}`, "Pass --config race.json or omit the flag to use defaults.");
  if (statSync(p).isDirectory()) {
    throw new RaceError(`config path is a directory: ${p}`, "Pass the config file itself, e.g. --config race.json");
  }
  return { config: readConfig(p), path: p };
}

function readConfig(p: string): RaceConfig {
  const raw = readFileSync(p, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new RaceError(`race.json is not valid JSON: ${(e as Error).message}`, "Validate with a JSON linter.");
  }
  if (!isPlainObject(parsed)) {
    throw new RaceError("race.json must be a JSON object", 'Top level should look like {"title": "...", "theme": "neutral"}');
  }
  validateConfig(parsed as RaceConfig);
  return parsed as RaceConfig;
}

// ---------- validation (generated from the field table) ----------

/** The longest echo of an untrusted key or value in an error message. */
const MAX_ECHO = 60;

/** throws `race.json: <what>` with a hint that states the fix */
type Fail = (what: string, hint: string) => never;

const isPlainObject = (v: unknown): v is Unknown => typeof v === "object" && v !== null && !Array.isArray(v);

const field = (key: string): FieldSpec => FIELDS.find((f) => f.key === key)!;

/** Untrusted text as an error message echoes it: control characters stripped, at most MAX_ECHO characters. */
export function echo(s: string): string {
  const clean = term(s);
  return clean.length > MAX_ECHO ? `${clean.slice(0, MAX_ECHO - 1)}…` : clean;
}

/** A value as JSON, briefly. */
const brief = (v: unknown): string => echo(JSON.stringify(v) ?? String(v));

/** The "why" of a rejected scalar: a value of the wrong type is named as such; anything else gets the field's own sentence with the value. */
function invalidWhy(f: FieldSpec, v: unknown): string {
  if (f.type === "enum" && typeof v !== "string") return "must be a string";
  // a number the type check refuses is a non-finite one (1e999); a finite number gets the field's own range sentence
  if (typeof v === "number" && !Number.isFinite(v)) return "must be a finite number";
  return f.invalid.replace("${v}", f.type === "enum" ? echo(String(v)) : brief(v));
}

/** Strict validation of race.json values — agents get the exact fix on error. Unknown keys are rejected too. */
export function validateConfig(cfg: RaceConfig): void {
  const fail: Fail = (what, hint) => {
    throw new RaceError(`race.json: ${what}`, hint);
  };
  const root = cfg as Unknown;
  // an editor may reference the emitted schema from the file it checks; the reference is not a config value
  if (root.$schema !== undefined && typeof root.$schema !== "string") {
    fail("$schema must be a string", 'e.g. "$schema": "./race.schema.json"');
  }
  rejectUnknownKeys(root, FIELDS, "", "race.json", fail, ["$schema"]);
  for (const f of FIELDS) {
    const v = root[f.key];
    if (v != null) checkValue(f, v, f.key, fail);
  }
}

/**
 * `where` names the object in error messages ("" at the root); `label` is how
 * the hint refers to its keys ("race.json", "intro", "annotations[]", "<name>").
 * `alsoAllowed`: keys tolerated without being config (the root's `$schema`).
 */
function rejectUnknownKeys(obj: Unknown, fields: readonly FieldSpec[], where: string, label: string, fail: Fail, alsoAllowed: readonly string[] = []): void {
  const valid = validKeys(fields);
  for (const key of Object.keys(obj)) {
    if (valid.includes(key) || alsoAllowed.includes(key)) continue;
    const suggestion = closest(key, valid);
    const at = where ? ` in ${term(where)}` : ""; // `where` is a trusted path, or already carries clipped names (see entryPath)
    const didYouMean = suggestion ? ` — did you mean '${suggestion}'?` : "";
    fail(`unknown key '${echo(key)}'${at}${didYouMean}`, `Valid ${label} keys: ${valid.join(", ")}`);
  }
}

function checkValue(f: FieldSpec, v: unknown, path: string, fail: Fail): void {
  if (f.shape) {
    checkContainer(f, v, path, fail);
    return;
  }
  if (!scalarOk(f, v)) fail(`${path} ${invalidWhy(f, v)}`, fieldHint(f));
  if (typeof v !== "string") return;
  if (f.format === "date") checkDate(v, path, fail);
}

/** A date-syntax field fails here, with its key — not later in the pipeline under the CSV parser's wording. The hint is the parser's own. */
function checkDate(v: string, path: string, fail: Fail): void {
  try {
    parseDate(v);
  } catch (e) {
    fail(`${path} '${echo(v)}' is not a recognized date`, isRaceError(e) ? (e.hint ?? "") : "");
  }
}

function checkContainer(f: FieldSpec, v: unknown, path: string, fail: Fail): void {
  const shape = f.shape!;
  switch (shape.kind) {
    case "object":
      if (!isPlainObject(v)) fail(`${path} ${f.invalid}`, fieldHint(f));
      checkObject(shape.fields, v, path, path, fail, f, path);
      return;
    case "array":
      if (!Array.isArray(v)) fail(`${path} ${f.invalid}`, fieldHint(f));
      v.forEach((item, i) => {
        const itemPath = `${path}[${i}]`;
        if ("item" in shape) {
          if (typeof item !== "string") fail(`${itemPath} must be a string`, fieldHint(f));
          return;
        }
        if (!isPlainObject(item)) fail(`${path} ${f.itemInvalid ?? f.invalid}`, fieldHint(f));
        checkObject(shape.fields, item, itemPath, `${path}[]`, fail, f, path);
      });
      return;
    case "map":
      if (!isPlainObject(v)) fail(`${path} ${f.invalid}`, fieldHint(f));
      for (const [name, entry] of Object.entries(v)) {
        const entryPath = `${path}.${echo(name)}`; // the series name is untrusted: clipped once, here
        if ("item" in shape) {
          if (typeof entry !== "string") fail(`${entryPath} must be a string`, fieldHint(f));
          continue;
        }
        if (!isPlainObject(entry)) fail(`${entryPath} ${f.itemInvalid ?? f.invalid}`, fieldHint(f));
        checkObject(shape.fields, entry, entryPath, `${path}.<name>`, fail, f, entryPath);
      }
  }
}

/**
 * Sub-keys of a fixed-shape object. A missing or malformed required sub-key is
 * reported on the parent (`parentPath`, with its `itemInvalid` if any) because
 * that is the sentence that names the fix, e.g. "annotations entries need
 * string date and label".
 */
function checkObject(
  fields: readonly FieldSpec[],
  obj: Unknown,
  path: string,
  label: string,
  fail: Fail,
  parent: FieldSpec,
  parentPath: string,
): void {
  rejectUnknownKeys(obj, fields, path, label, fail);
  const badRequired = (): never => fail(`${parentPath} ${parent.itemInvalid ?? parent.invalid}`, fieldHint(parent));
  for (const f of fields) {
    const v = obj[f.key];
    if (v == null) {
      if (f.required) badRequired();
      continue;
    }
    if (f.required && !scalarOk(f, v)) badRequired();
    checkValue(f, v, `${path}.${f.key}`, fail);
  }
}

// ---------- flag merge (generated from the field table) ----------

/** Every flag name the table defines, as parseArgs reports it (kebab-case, plus `no-<flag>` for booleans). */
const FLAG_KEYS = new Set(Object.keys(flagOptions()));

/** Set a dotted key path on a copy-on-write basis: the input config is never mutated. */
function setPath(target: Unknown, path: string, value: unknown): void {
  const parts = path.split(".");
  let node = target;
  for (const part of parts.slice(0, -1)) {
    node[part] = isPlainObject(node[part]) ? { ...node[part] } : {};
    node = node[part] as Unknown;
  }
  node[parts[parts.length - 1]!] = value;
}

/**
 * Apply CLI flag overrides over the file config (raw parseArgs values, kebab-case
 * flag names). Only flags the user passed win. A boolean field has two flags:
 * `--<flag>` sets true, `--no-<flag>` sets false and wins when both are passed.
 */
export function mergeFlags(cfg: RaceConfig, flags: Record<string, string | boolean | number | undefined>): RaceConfig {
  const out: Unknown = { ...cfg };
  // a key the table does not know would be dropped silently — the bug that made a mistyped flag a no-op
  for (const key of Object.keys(flags)) {
    if (!FLAG_KEYS.has(key)) {
      throw new RaceError(`mergeFlags: unknown flag key '${key}'`, "Pass the raw parseArgs values of table flags only; command options such as --out are not race.json values.");
    }
  }
  for (const [path, f] of fieldPaths()) {
    if (!f.flag) continue;
    if (f.type === "boolean") {
      if (flags[`no-${f.flag}`] === true) setPath(out, path, false);
      else if (flags[f.flag] === true) setPath(out, path, true);
      continue;
    }
    const v = flags[f.flag];
    if (v == null) continue;
    setPath(out, path, f.type === "number" || f.type === "int" ? Number(v) : String(v));
  }
  return out as RaceConfig;
}

export function resolveDimensions(cfg: RaceConfig): { width: number; height: number } {
  // the default preset has one home, the table
  const preset = cfg.size ?? (field("size").default as keyof typeof SIZE_PRESETS);
  const [w, h] = SIZE_PRESETS[preset]!;
  // width/height end up interpolated into generated HTML attributes — only
  // sane integers ever make it through (see validateConfig for the source).
  const dim = (v: number | undefined, fallback: number, name: string): number => {
    if (v == null) return fallback;
    const spec = field(name);
    if (!scalarOk(spec, v)) {
      throw new RaceError(`${name} must be an integer between ${spec.min} and ${spec.max}, got ${JSON.stringify(v)}`, `Remove ${name} to use the ${preset} preset default.`);
    }
    return v;
  };
  return { width: dim(cfg.width, w, "width"), height: dim(cfg.height, h, "height") };
}
