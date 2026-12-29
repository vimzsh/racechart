import { spawnSync } from "node:child_process";
import { accessSync, closeSync, constants, existsSync, mkdtempSync, openSync, readdirSync, readSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RaceError } from "../core/errors.js";

// ---------- Chrome discovery ----------

/** PATH names, most preferred first. */
const PATH_NAMES = ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome", "chrome"];

/** Everything discovery reads, so tests can point it at a sandbox. */
export interface ChromeProbe {
  /** `~`: the app bundles under ~/Applications and the browser caches */
  home: string;
  /** prepended to every absolute system path (/usr, /Applications, …) */
  root: string;
  /** RACECHART_CHROME / CHROME_PATH, the Windows install locations, the tools' cache overrides */
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  /** resolves the PATH names to executable paths */
  which: (names: readonly string[]) => string[];
  /** the last-resort check: `true` when this headless shell rendered a frame, else why it did not */
  renders: (binary: string) => ProbeVerdict;
  /** how long the real check may take per shell before it is cut off */
  probeTimeoutMs: number;
}

/** The last-resort check's answer: rendered, or the reason it did not. */
export type ProbeVerdict = true | string;

/** A cached headless shell that was found but not trusted. */
export interface Unrenderable {
  binary: string;
  /** why it was not trusted — it is shown to the user, so it says what happened */
  reason: string;
}

/** What one discovery run came to. */
export interface Discovery {
  chrome: string | null;
  /** headless shells that were found but failed the last-resort check */
  unrenderable: Unrenderable[];
  /** the RACECHART_CHROME / CHROME_PATH that could not be used, and why */
  ignored: string | null;
}

/** What discovery answers when the machine has no browser to offer — or will not let us look. */
const NOTHING: Discovery = { chrome: null, unrenderable: [], ignored: null };

/** One look at the machine, in discovery order; null when it has nothing to offer. */
type Step = () => Discovery | null;

/**
 * A step must never be the thing that breaks discovery. Whatever goes wrong
 * inside it — a directory that will not list, a `which` that will not start, a
 * temp dir that cannot be created — it finds nothing, and the next step runs.
 */
function guarded<T>(run: () => T, fallback: T): T {
  try {
    return run();
  } catch {
    return fallback;
  }
}

/**
 * Locate a Chrome/Chromium for PNG rendering:
 *
 *   1. RACECHART_CHROME, then CHROME_PATH — used as given when it names a file
 *      that can be started; anything else (a directory, a file without the
 *      exec bit, a typo) is ignored and reported (ignoredChromeOverride)
 *   2. PATH: chromium, chromium-browser, google-chrome-stable, google-chrome, chrome
 *   3. macOS app bundles → Windows default locations → Linux distro paths
 *   4. browser caches: Playwright's, then Puppeteer's — the highest version wins
 *   5. as a last resort, verified: cached headless shells (Playwright, Puppeteer)
 *
 * Steps 3-4 only check that an executable file is there — nothing is started
 * but a single `which`. Versions are read from the directory names, so they
 * are only compared within one step: Playwright's `chromium-1223` is a build
 * revision, not a Chrome version, and never races Puppeteer's
 * `linux-150.0.7871.24`.
 *
 * Step 5 is different on purpose. A headless shell is not a browser anybody
 * installed — it is whatever a tool happened to download, possibly only
 * partly — so each one has to render a test frame before it is trusted, and
 * one that cannot is skipped for the next.
 *
 * The answer is a string or null, never an exception (see `guarded`).
 */
export function locateChrome(probe: Partial<ChromeProbe> = {}): string | null {
  return discoverChrome(probe).chrome;
}

/** locateChrome with everything the run noticed (see Discovery). */
export function discoverChrome(probe: Partial<ChromeProbe> = {}): Discovery {
  return guarded(() => discover(probe), NOTHING);
}

function discover(probe: Partial<ChromeProbe>): Discovery {
  // an unusable probe (a field of the wrong kind) leaves nothing to look at
  const ctx = guarded(() => context(probe), null as ChromeProbe | null);
  if (ctx === null) return NOTHING;

  // what the steps notice on the way, kept for the errors and `doctor` that report it
  const notes = { unrenderable: [] as Unrenderable[], ignored: null as string | null };
  const found = (chrome: string): Discovery => ({ chrome, unrenderable: [], ignored: null });
  const outcome = (chrome: string | null): Discovery => ({ chrome, unrenderable: notes.unrenderable, ignored: notes.ignored });
  const steps: Step[] = [
    () => fromEnv(ctx, notes),
    () => fromPath(ctx),
    ...guarded(() => installPatterns(ctx), [] as string[][]).map((patterns): Step => () => {
      const [chrome] = newestFirst(patterns.flatMap(globSync));
      return chrome === undefined ? null : found(chrome);
    }),
    ...guarded(() => headlessShellPatterns(ctx), [] as string[][]).map((patterns): Step => () => {
      for (const shell of newestFirst(patterns.flatMap(globSync))) {
        const verdict = ctx.renders(shell);
        if (verdict === true) return found(shell);
        notes.unrenderable.push({ binary: shell, reason: verdict });
      }
      return null;
    }),
  ];
  for (const step of steps) {
    const hit = guarded(step, null);
    if (hit) return outcome(hit.chrome);
  }
  return outcome(null);
}

/** The real machine, narrowed to what the probe asks for. */
function context(probe: Partial<ChromeProbe>): ChromeProbe {
  const ctx = {
    home: probe.home ?? homedir(),
    root: probe.root ?? "",
    env: probe.env ?? process.env,
    platform: probe.platform ?? process.platform,
    which: probe.which ?? whichAll,
    probeTimeoutMs: probe.probeTimeoutMs ?? PROBE_TIMEOUT_MS,
  } as ChromeProbe;
  ctx.renders = probe.renders ?? ((binary: string) => rendersFrame(binary, ctx.probeTimeoutMs));
  return ctx;
}

/**
 * Step 1. The override is used exactly as the user wrote it, with nothing
 * second-guessed — as long as it is a file that can be started. Anything else
 * used to pass on existence alone: `doctor` printed ✓ next to a path that then
 * failed every render with the same unhelpful message. It is now passed over
 * for discovery, and the reason goes into `notes.ignored`.
 */
function fromEnv({ env }: ChromeProbe, notes: { ignored: string | null }): Discovery | null {
  for (const key of ["RACECHART_CHROME", "CHROME_PATH"]) {
    const value = env[key];
    if (!value) continue;
    const why = unusable(value);
    if (why === null) return { chrome: value, unrenderable: [], ignored: notes.ignored };
    notes.ignored ??= `${key}=${value} was ignored: it ${why}`;
  }
  return null;
}

/** Step 2: one `which` for every name, then the names in order of preference. */
function fromPath(ctx: ChromeProbe): Discovery | null {
  const onPath = ctx.which(PATH_NAMES);
  for (const name of PATH_NAMES) {
    const hit = onPath.find((p) => isNamed(p, name, ctx.platform));
    if (hit) return { chrome: hit, unrenderable: [], ignored: null };
  }
  return null;
}

let machine: Discovery | undefined;

/** Chrome for PNG rendering, or null when there is none; discovered once per process. Total, like locateChrome. */
export function findChrome(): string | null {
  return (machine ??= guarded(() => discover({}), NOTHING)).chrome;
}

/**
 * Headless shells the last discovery found but could not render a test frame
 * (step 5) — so a PNG error can say why discovery gave up on them.
 */
export function unrenderableShells(): readonly Unrenderable[] {
  findChrome();
  return machine!.unrenderable;
}

/**
 * The RACECHART_CHROME / CHROME_PATH the last discovery had to pass over, and
 * why — for `doctor` to show. Without it a wrong path is invisible: discovery
 * finds another browser and prints ✓, or none and says "set RACECHART_CHROME",
 * which is exactly what the user did.
 */
export function ignoredChromeOverride(): string | null {
  findChrome();
  return machine!.ignored;
}

/** Steps 3 and 4, in order: the patterns of a step compete on version, an empty step is skipped. */
function installPatterns({ home, root, env, platform }: ChromeProbe): string[][] {
  const exe = platform === "win32" ? "chrome.exe" : "chrome";
  const macApps = ["Google Chrome", "Chromium", "Google Chrome Canary"].flatMap((app) => [
    `${root}/Applications/${app}.app/Contents/MacOS/${app}`,
    `${home}/Applications/${app}.app/Contents/MacOS/${app}`,
  ]);
  const windows = ["PROGRAMFILES", "PROGRAMW6432", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
    .map((name) => envValue(env, name))
    .filter((base): base is string => Boolean(base))
    .flatMap((base) => [join(base, "Google", "Chrome", "Application", exe), join(base, "Chromium", "Application", exe)]);
  const linux = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/lib/chromium/chromium",
    "/usr/lib/chromium-browser/chromium-browser",
    "/opt/google/chrome/chrome",
    "/snap/bin/chromium",
    "/usr/bin/google-chrome-stable",
  ].map((p) => root + p);

  const cache = cacheDirs(home, env, platform);
  const layout = cacheLayouts(platform);
  return [
    macApps,
    windows,
    linux,
    under(cache.playwright, layout.playwright.browser),
    under(cache.puppeteer, layout.puppeteer.browser),
  ];
}

/** Step 5: the headless shells each tool downloads, each tool's newest first. */
function headlessShellPatterns(ctx: ChromeProbe): string[][] {
  const cache = cacheDirs(ctx.home, ctx.env, ctx.platform);
  const layout = cacheLayouts(ctx.platform);
  return [under(cache.playwright, layout.playwright.shell), under(cache.puppeteer, layout.puppeteer.shell)];
}

/** `dir` + each pattern; globSync normalizes the separators. */
const under = (dir: string, patterns: string[]): string[] => patterns.map((p) => `${dir}/${p}`);

/**
 * Cache directories, by each tool's own rules (Playwright 1.62, Puppeteer 25):
 * Playwright and Puppeteer let the user move the cache with an
 * environment variable, and keep it under ~/Library/Caches on macOS, and Playwright
 * under %LOCALAPPDATA% on Windows.
 */
function cacheDirs(home: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): { playwright: string; puppeteer: string } {
  const get = (name: string): string | undefined => {
    const value = envValue(env, name);
    return value ? resolve(value) : undefined;
  };
  const macCache = join(home, "Library", "Caches");
  const xdgCache = get("XDG_CACHE_HOME") ?? join(home, ".cache");
  // `PLAYWRIGHT_BROWSERS_PATH=0` means "inside the playwright package", which is not ours to find
  const playwrightPath = envValue(env, "PLAYWRIGHT_BROWSERS_PATH");
  return {
    playwright:
      playwrightPath && playwrightPath !== "0"
        ? resolve(playwrightPath)
        : join(platform === "darwin" ? macCache : platform === "win32" ? (get("LOCALAPPDATA") ?? join(home, "AppData", "Local")) : xdgCache, "ms-playwright"),
    puppeteer:
      get("PUPPETEER_CACHE_DIR") ??
      (envValue(env, "XDG_CACHE_HOME") ? join(xdgCache, "puppeteer") : join(platform === "darwin" ? macCache : join(home, ".cache"), "puppeteer")),
  };
}

/** A tool's cache: where it unpacks a full Chrome and a headless shell, relative to the cache directory. */
interface CacheLayout {
  browser: string[];
  shell: string[];
}

/**
 * Cache layouts as the tools unpack them (from their sources): Playwright uses
 * `chromium-<revision>` and `chromium_headless_shell-<revision>`, Puppeteer
 * `<browser>/<platform>-<version>`.
 */
function cacheLayouts(platform: NodeJS.Platform): { playwright: CacheLayout; puppeteer: CacheLayout } {
  const macApp = "*.app/Contents/MacOS/*hrom*";
  if (platform === "win32") {
    const exe = "chrome.exe";
    const shell = "chrome-headless-shell.exe";
    return {
      playwright: { browser: [`chromium-*/chrome-win*/${exe}`], shell: [`chromium_headless_shell-*/chrome-headless-shell-win*/${shell}`] },
      puppeteer: { browser: [`chrome/win*/chrome-win*/${exe}`], shell: [`chrome-headless-shell/win*/chrome-headless-shell-win*/${shell}`] },
    };
  }
  if (platform === "darwin") {
    const shell = "chrome-headless-shell";
    return {
      playwright: { browser: [`chromium-*/chrome-mac*/${macApp}`], shell: [`chromium_headless_shell-*/chrome-headless-shell-mac*/${shell}`] },
      puppeteer: { browser: [`chrome/mac*/chrome-mac*/${macApp}`], shell: [`chrome-headless-shell/mac*/chrome-headless-shell-mac*/${shell}`] },
    };
  }
  const shell = "chrome-headless-shell";
  return {
    // chrome-linux64 (x64) and chrome-linux (arm64 and older x64); the arm64 shell is `chrome-linux/headless_shell`
    playwright: {
      browser: ["chromium-*/chrome-linux*/chrome"],
      shell: [`chromium_headless_shell-*/chrome-headless-shell-linux*/${shell}`, "chromium_headless_shell-*/chrome-linux/headless_shell"],
    },
    puppeteer: { browser: ["chrome/linux*/chrome-linux*/chrome"], shell: [`chrome-headless-shell/linux*/chrome-headless-shell-linux*/${shell}`] },
  };
}

/** One `which` call for every PATH name — the only process discovery starts. (`where` on Windows.) */
function whichAll(names: readonly string[]): string[] {
  const res = spawnSync(process.platform === "win32" ? "where" : "which", [...names], { encoding: "utf8", timeout: 5000 });
  if (res.error || typeof res.stdout !== "string") return [];
  return res.stdout.split("\n").map((line) => line.trim()).filter((p) => isAbsolute(p) && isExecutable(p));
}

/** Environment lookup, case-insensitive like Windows itself (ProgramFiles vs PROGRAMFILES). */
function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const direct = env[name];
  if (direct != null) return direct;
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** A PATH hit is the browser it is named after, wherever it lives; a Windows name carries an .exe suffix. */
function isNamed(p: string, name: string, platform: NodeJS.Platform): boolean {
  const base = basename(p);
  return platform === "win32" ? base.toLowerCase().replace(/\.exe$/, "") === name : base === name;
}

/**
 * The existing executables among `paths`, highest version first. Ties keep the
 * order the patterns were given in (the sort is stable), so fixed system paths
 * stay in their preference order.
 */
function newestFirst(paths: string[]): string[] {
  return paths.filter((p, i) => paths.indexOf(p) === i && isExecutable(p)).sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
}

/**
 * Numeric version taken from the path, most specific directory first:
 * `chromium-1223/chrome-linux64/chrome` → [1223],
 * `chrome/linux-150.0.7871.24/chrome-linux64/chrome` → [150, 0, 7871, 24].
 * Platform directories (chrome-linux64, chrome-mac-arm64) carry no version.
 */
function versionOf(p: string): number[] {
  const segs = p.replaceAll("\\", "/").split("/");
  segs.pop(); // the binary name never carries the version
  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = segs[i]!;
    const revision = /^(?:chromium|chrome)[-_](?:headless[-_]shell[-_])?(\d+)$/i.exec(seg);
    if (revision) return [Number(revision[1])];
    const dotted = /(?:^|[-_])(\d+\.\d+(?:\.\d+)*)$/.exec(seg);
    if (dotted) return dotted[1]!.split(".").map(Number);
  }
  return [];
}

/** > 0 when `a` is a higher version than `b`. */
function compareVersions(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Minimal synchronous glob over the fs: `*` and `?` within one path segment
 * (the caches have a fixed depth, so there is no `**`). No dependencies.
 * Hits come out in name order, never in whatever order the directory lists.
 */
function globSync(pattern: string): string[] {
  const normalized = pattern.replaceAll("\\", "/");
  const parts = normalized.split("/").filter(Boolean);
  // `C:` keeps its drive; //server/share is a UNC path; everything else is rooted at /
  const start = /^[A-Za-z]:$/.test(parts[0] ?? "")
    ? parts.shift()!
    : normalized.startsWith("//")
      ? join(`//${parts.shift()}`, parts.shift()!)
      : "/";
  let paths = [start];
  for (const seg of parts) {
    const re = wildcard(seg);
    paths = re
      ? paths.flatMap((dir) => listDir(dir).filter((name) => re.test(name)).sort().map((name) => join(dir, name)))
      : paths.map((dir) => join(dir, seg));
  }
  return paths;
}

function wildcard(seg: string): RegExp | null {
  if (!/[*?]/.test(seg)) return null;
  return new RegExp(`^${seg.replace(/[.+^${}()|[\]\\*?]/g, (c) => (c === "*" ? "[^/]*" : c === "?" ? "[^/]" : `\\${c}`))}$`);
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Why a path cannot be started as the browser, or null when it can. */
function unusable(p: string): string | null {
  let st: Stats;
  try {
    st = statSync(p); // symlinks followed
  } catch {
    return "does not exist";
  }
  if (st.isDirectory()) return "is a directory";
  if (!st.isFile()) return "is not a regular file";
  try {
    accessSync(p, constants.X_OK);
  } catch {
    return "is not executable";
  }
  return null;
}

/** An executable regular file (symlinks followed) — not a directory, not a dangling link. */
function isExecutable(p: string): boolean {
  return unusable(p) === null;
}

// ---------- PNG snapshot ----------

export interface SnapshotOptions {
  deviceScaleFactor?: 1 | 2;
  width: number;
  height: number;
  out: string;
  /** query string appended to the file URL, e.g. "t=12.5&scale=2" */
  query: string;
  timeoutMs?: number;
}

/** Flags of every launch. Root cannot use the setuid sandbox, so it gets --no-sandbox. */
export function headlessArgs(scale = 1): string[] {
  return [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--hide-scrollbars",
    `--force-device-scale-factor=${scale}`,
    ...(process.geteuid?.() === 0 ? ["--no-sandbox"] : []),
  ];
}

/** A test frame is a trivial page: a browser still starting after this long is not going to render. */
const PROBE_TIMEOUT_MS = 10_000;
/** After the cap the browser gets SIGTERM and this long to exit on its own before it is SIGKILLed. */
const PROBE_GRACE_MS = 1_000;
/** Slack for the runner on top of cap + grace: starting node, and a loaded machine. */
const PROBE_SLACK_MS = 5_000;

/**
 * The runner: a child process that starts the browser in a process group of
 * its own and ends the group when it must — this needs an async spawn and a
 * timer, and findChrome has to stay synchronous. Every launch of the browser
 * goes through it, the probe's and the render's alike.
 *
 *   node -e <this script> <timeoutMs> <graceMs> <command> [args…]
 *
 * Prints the group's id first (for the caller's last resort), then exits with
 *   0  the command exited on its own
 *   3  it was still running at the cap and was killed
 *   2  it could not be started (its error's code on stderr)
 * On every exit path the whole group is killed, so nothing the command started
 * outlives it: not a child a wrapper left behind, not a browser's helpers.
 * Nothing of the caller's is inherited either (`stdio: "ignore"`), so Chrome's
 * crashpad/GCM helpers cannot hold open a pipe the caller waits on.
 */
const PROBE_RUNNER = `
const { spawn } = require("node:child_process");
const [timeout, graceMs, capture, command, ...args] = process.argv.slice(1);
let child;
try {
  child = spawn(command, args, { detached: true, stdio: capture === "dom" ? ["ignore", 3, "ignore"] : "ignore" });
} catch {
  process.exit(2);
}
console.log(child.pid);
let done = false;
let grace;
let cutOff = false;
const group = (signal) => {
  try {
    process.kill(-child.pid, signal);
  } catch {}
};
const finish = (code) => {
  if (done) return;
  done = true;
  clearTimeout(cap);
  clearTimeout(grace);
  group("SIGKILL");
  process.exit(code);
};
const cap = setTimeout(() => {
  cutOff = true;
  group("SIGTERM");
  grace = setTimeout(() => finish(3), Number(graceMs));
}, Number(timeout));
child.once("error", (e) => {
  require("node:fs").writeSync(2, String(e.code ?? e.message));
  finish(2);
});
child.once("exit", () => finish(cutOff ? 3 : 0));
`;

/** How the runner's run of the browser ended. */
type ProbeRun = "exited" | "cut off" | "not started" | "failed";
/** That, and — when the browser could not be started — the error's code (ENOENT, EACCES…). */
interface BrowserRun {
  outcome: ProbeRun;
  error: string | null;
}

/**
 * Run `command` under the runner and wait for it. The runner enforces the cap;
 * this call only makes sure the answer arrives even if the runner itself is
 * cut off (it gets the cap and the grace, plus slack) — and then kills the
 * group the runner announced, so that path leaves nothing behind either.
 */
function runUnderCap(command: string, args: string[], timeoutMs: number, captureFd?: number): BrowserRun {
  const res = spawnSync(process.execPath, ["-e", PROBE_RUNNER, String(timeoutMs), String(PROBE_GRACE_MS), captureFd == null ? "ignore" : "dom", command, ...args], {
    stdio: captureFd == null ? "pipe" : ["ignore", "pipe", "pipe", captureFd],
    encoding: "utf8",
    timeout: timeoutMs + PROBE_GRACE_MS + PROBE_SLACK_MS,
    killSignal: "SIGKILL",
  });
  const exitedCleanly = !res.error && (res.status === 0 || res.status === 2 || res.status === 3);
  if (!exitedCleanly) killAnnouncedGroup(res.stdout);
  const error = typeof res.stderr === "string" ? res.stderr.trim() : "";
  // the runner cut off is a render cut off; the runner not started is a browser not started, and says why
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    return code === "ETIMEDOUT" ? { outcome: "cut off", error: null } : { outcome: "not started", error: code ?? res.error.message };
  }
  if (res.status === 3) return { outcome: "cut off", error: null };
  if (res.status === 2) return { outcome: "not started", error: error || null };
  return { outcome: res.status === 0 ? "exited" : "failed", error: null };
}

/**
 * Last resort, when the runner could not end the group itself: kill the group
 * whose id it printed. That id came from our own child over a private pipe,
 * so it is a group this call started — and never 0 or 1, which would be ours.
 */
function killAnnouncedGroup(announced: unknown): void {
  const pid = Number(typeof announced === "string" ? announced.trim().split("\n")[0] : NaN);
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

/**
 * The last-resort check (step 5): render a throwaway page with the flags
 * snapshotHTML uses. A shell that cannot do that is left alone — it would fail
 * every later render with a far less helpful error.
 *
 * The cap is hard. At its end the browser's whole process group gets SIGTERM,
 * a second later SIGKILL: a wrapper that ignores TERM, or one that keeps a
 * child running behind it, cannot hold this call open or leave anything alive.
 * Never throws — whatever goes wrong, the answer is a reason, not an exception.
 */
function rendersFrame(chrome: string, timeoutMs: number = PROBE_TIMEOUT_MS): ProbeVerdict {
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(tmpdir(), "racechart-probe-"));
  } catch (e) {
    // the machine's fault, not the shell's: TMPDIR missing or unwritable
    return `could not create a temp dir for the Chrome probe (${messageOf(e)})`;
  }
  try {
    const page = join(dir, "probe.html");
    writeFileSync(page, "<!doctype html><title>racechart</title><body>probe</body>");
    const out = join(dir, "probe.png");
    const args = [...headlessArgs(), "--window-size=64,64", `--screenshot=${out}`, "--virtual-time-budget=100", pathToFileURL(page).href];
    const { outcome } = runUnderCap(chrome, args, timeoutMs);
    if (outcome === "cut off") return `it was still running after ${timeoutMs / 1000} s and was killed`;
    if (outcome === "not started") return "it could not be started";
    if (outcome === "failed") return "the test frame could not be run";
    // a file merely being there proves nothing: a broken download may touch it and write nothing
    if (isPng(out)) return true;
    return existsSync(out) ? "it wrote something that is not a PNG" : "it exited without writing the screenshot";
  } catch (e) {
    return `the test frame could not be run (${messageOf(e)})`;
  } finally {
    try {
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A file that starts with the PNG signature (so not empty, not text, not a stub). */
function isPng(p: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(p, "r");
    const head = Buffer.alloc(PNG_SIGNATURE.length);
    return readSync(fd, head, 0, head.length, 0) === head.length && head.equals(PNG_SIGNATURE);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Render a single deterministic frame of a racechart HTML file to PNG using
 * headless Chrome's built-in screenshot. No puppeteer, no dependencies.
 */
export function snapshotHTML(htmlPath: string, opts: SnapshotOptions): void {
  const chrome = findChrome();
  if (!chrome) {
    // why each cached headless shell was passed over: "could not render a test frame" would
    // hide the difference between a broken download and a machine that cannot run the probe
    const stuck = unrenderableShells();
    const first = stuck[0];
    const why = first ? ` (first: ${first.binary}: ${first.reason}${stuck.length > 1 ? `; and ${stuck.length - 1} more` : ""})` : "";
    throw new RaceError(
      "no Chrome/Chromium found for PNG rendering",
      first
        ? `${stuck.length} cached headless shell(s) found, but none passed the test frame${why}. Set RACECHART_CHROME to a working browser or install chromium.`
        : "Install chromium or set RACECHART_CHROME=/path/to/chrome.",
    );
  }
  const url = pathToFileURL(htmlPath).href + (opts.query ? `?${opts.query}` : "");
  const args = [...headlessArgs(opts.deviceScaleFactor), `--window-size=${opts.width},${opts.height}`, `--screenshot=${opts.out}`, "--virtual-time-budget=6000", url];
  // NOTE: no --user-data-dir, and so no temp profile either. Chrome 148 headless hangs
  // indefinitely when a user-data-dir is passed on this stack (crashpad helpers never
  // exit); without it the browser exits cleanly after the screenshot. When it does not,
  // the runner ends the whole browser at the cap — nothing of it outlives the render.
  // never let a pre-existing file masquerade as fresh output
  if (existsSync(opts.out)) unlinkSync(opts.out);
  const timeoutMs = opts.timeoutMs ?? 60000;
  const run = runUnderCap(chrome, args, timeoutMs);
  if (run.outcome === "not started") {
    throw new RaceError(`Chrome failed to run${run.error ? ` (${run.error})` : ""}`, "If the binary is broken, point RACECHART_CHROME at a working one.");
  }
  if (run.outcome === "cut off") {
    throw new RaceError(
      `Chrome was still running after ${secs(timeoutMs)} s and was stopped`,
      "A frame normally takes seconds. A loaded machine, or other Chrome instances running at the same time, can hold one up: try again when it is quiet.",
    );
  }
  if (!existsSync(opts.out)) {
    throw new RaceError("Chrome did not produce a screenshot", `command: ${chrome} ${args.join(" ")}`);
  }
}

/** Milliseconds as an error shows them: at most 3 decimals, no trailing zeros (0.6 s, 60 s). */
const secs = (ms: number): string => String(Number((ms / 1000).toFixed(3)));
