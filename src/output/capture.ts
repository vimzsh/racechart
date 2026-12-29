/**
 * Direct video capture: the page draws every frame on its canvas, converts the
 * pixels to a video frame and posts it to this process, which pipes it into
 * ffmpeg. The race is a single canvas, so no screenshots are needed, and nothing
 * is downloaded: Chrome and ffmpeg are all it takes. The server listens on the loopback interface only,
 * and answers nothing but requests that carry this run's random path.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Writable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RaceError } from "../core/errors.js";
import { fontFaceCSS, packageRoot } from "../core/themes.js";
import type { RaceData } from "../core/types.js";
import { type CompositionOptions, compositionTiming, filmFrames, filmOf } from "./composition.js";
import { embedJSON } from "./html.js";
import { headlessArgs } from "./snapshot.js";

/** A frame takes milliseconds; a page that has sent none for this long is not going to. */
const STALL_MS = 60_000;
/** How long the browser gets to quit by itself. */
const QUIT_MS = 5_000;

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** The run was ended by a signal. Everything of the capture is cleaned up; the caller does the same and passes the signal on. */
export class Interrupted extends Error {
  constructor(readonly signal: NodeJS.Signals) {
    super(`interrupted (${signal})`);
  }
}

/** True when ffmpeg runs and can write H.264. */
export function hasEncoder(): boolean {
  const res = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 15_000 });
  return !res.error && res.status === 0 && /\blibx264\b/.test(res.stdout);
}

export interface CaptureOptions extends CompositionOptions {
  chrome: string;
  /** the MP4 to write */
  out: string;
  /** absolute path of the music track */
  music?: string;
  /** called with every frame that is in */
  onFrame?: (done: number, total: number) => void;
  stallMs?: number;
}

/** Renders the film to an MP4 and resolves with the number of frames written. */
export async function captureVideo(data: RaceData, opts: CaptureOptions): Promise<number> {
  const total = filmFrames(data, opts);
  const { width, height } = evenSize(data);
  const frameBytes = (width * height * 3) / 2;
  const token = randomBytes(16).toString("hex");
  const page = capturePage(data, opts, total);
  const profile = mkdtempSync(join(tmpdir(), "racechart-chrome-"));

  const ffmpeg = spawn("ffmpeg", encodeArgs(data, opts), { stdio: ["pipe", "ignore", "pipe"] });
  let chrome: ChildProcess | undefined;
  let log = "";
  ffmpeg.stderr!.on("data", (chunk: Buffer) => (log = (log + chunk.toString()).slice(-2000)));

  let done = 0;
  let last: Buffer | null = null;
  let timer: NodeJS.Timeout | undefined;
  const server = createServer();
  // the browser runs in a group of its own: a Ctrl-C or a closed terminal reaches this process only, and has to end it as well
  let signalled: NodeJS.Signals | undefined;
  let onSignal = (signal: NodeJS.Signals): void => void signal;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (what: string, hint = ""): void => reject(new RaceError(what, hint));
      onSignal = (signal) => fail(`interrupted (${(signalled = signal)})`);
      // `on`: a second Ctrl-C must not cut the cleaning up short
      for (const signal of SIGNALS) process.on(signal, onSignal);
      const stallMs = opts.stallMs ?? STALL_MS;
      const alive = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => fail(done < total ? `no frame arrived for ${stallMs / 1000} s (${done} of ${total} are in)` : `ffmpeg did not finish the file within ${stallMs / 1000} s`), stallMs);
      };
      ffmpeg.once("error", (e) => fail(`ffmpeg could not be started: ${e.message}`));
      ffmpeg.stdin!.on("error", () => {}); // ffmpeg went away: its exit below says why
      ffmpeg.once("close", (code) => (code === 0 && done === total ? resolve() : fail(`ffmpeg stopped (exit ${code}) after ${done} of ${total} frames`, log.trim())));

      const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const [, key, what] = (req.url ?? "").split("/");
        if (key !== token) return void res.writeHead(404).end();
        if (req.method === "GET") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
        const body = await bytes(req, frameBytes);
        if (what === "error") return fail(`the chart could not be drawn: ${body.toString().slice(0, 300)}`);
        // an empty body stands for the frame before it, which a hold repeats
        if (body.length > 0) last = body;
        if (!last || last.length !== frameBytes) return fail(`a frame of ${body.length} bytes arrived, expected ${frameBytes}`);
        const flowing = ffmpeg.stdin!.write(last);
        done++;
        alive();
        opts.onFrame?.(done, total);
        // the page waits for this answer, so frames never pile up in memory
        if (!flowing) await drained(ffmpeg.stdin!);
        res.end();
        if (done === total) ffmpeg.stdin!.end();
      };
      server.on("request", (req, res) => void answer(req, res).catch((e: Error) => fail(`frame ${done + 1} was lost: ${e.message}`)));
      server.once("error", (e) => fail(`no local port for the capture: ${e.message}`));
      server.listen(0, "127.0.0.1", () => {
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${token}/`;
        chrome = spawn(opts.chrome, [...headlessArgs(), "--allow-scripts-to-close-windows", `--user-data-dir=${profile}`, url], { stdio: "ignore", detached: process.platform !== "win32" });
        chrome.once("error", (e) => fail(`Chrome could not be started: ${e.message}`));
        chrome.once("exit", () => done < total && fail(`Chrome exited after ${done} of ${total} frames`));
        alive();
      });
    });
  } catch (e) {
    if (!signalled) throw e;
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
    ffmpeg.kill("SIGKILL");
    await stop(chrome);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
  // also one that came while the browser was quitting
  if (signalled) throw new Interrupted(signalled);
  return done;
}

/**
 * Ends the browser this run started, and waits until it is gone. It is asked
 * first, with SIGINT: on SIGTERM and SIGKILL Chrome leaves a directory of its
 * own in the temp dir. Whatever then still runs of its group is killed.
 */
async function stop(chrome: ChildProcess | undefined): Promise<void> {
  if (!chrome?.pid) return;
  const kill = (): void => {
    try {
      if (process.platform === "win32") chrome.kill();
      else process.kill(-chrome.pid!, "SIGKILL");
    } catch {
      // gone already
    }
  };
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const gone = new Promise((resolve) => chrome.once("exit", resolve));
    if (process.platform === "win32") kill();
    else chrome.kill("SIGINT");
    const cap = setTimeout(kill, QUIT_MS);
    await gone;
    clearTimeout(cap);
  }
  if (process.platform !== "win32") kill();
}

/** Resolves when a full pipe has room again, or is gone. */
function drained(pipe: Writable): Promise<void> {
  return new Promise((resolve) => {
    const next = (): void => {
      pipe.off("drain", next).off("close", next);
      resolve();
    };
    pipe.on("drain", next).on("close", next);
  });
}

async function bytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error("it is larger than the canvas");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/** What the page makes of its pixels, and what the file says they are: untagged, players guess. */
const COLORS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];

/** H.264 stores color for every second pixel, so an odd canvas loses its last column or row. */
const evenSize = ({ width, height }: RaceData): { width: number; height: number } => ({ width: width & ~1, height: height & ~1 });

export function encodeArgs(data: RaceData, opts: CaptureOptions): string[] {
  const { total } = compositionTiming(data, opts);
  const { width, height } = evenSize(data);
  return [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "yuv420p", ...COLORS, "-s", `${width}x${height}`, "-r", String(data.fps), "-i", "-",
    ...(opts.music ? ["-i", opts.music, "-map", "0:v", "-map", "1:a", "-af", `volume=${opts.volume ?? 0.85},apad`, "-c:a", "aac", "-b:a", "192k", "-t", String(total)] : []),
    ...COLORS,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-movflags", "+faststart",
    opts.out,
  ];
}

/**
 * RGBA to the planes of a video frame of W x H (4:2:0, bt709, limited range). The
 * page does it, because that leaves 1.5 bytes of a pixel to send instead of 4: its
 * source is put into the page, so it may use nothing from this file. A chart is
 * mostly flat, so a pixel like the one before it costs a comparison.
 */
export function yuvFrame(image: { data: Uint8ClampedArray; width: number }, W: number, H: number): Uint8Array {
  const frame = new Uint8Array((W * H * 3) / 2);
  const px = new Uint32Array(image.data.buffer), stride = image.width;
  let was = -1, luma = 0, u = W * H, v = u + (W * H) / 4, a0 = -1, b0 = -1, c0 = -1, d0 = -1, cb = 128, cr = 128;
  for (let y = 0, out = 0; y < H; y++) {
    for (let i = y * stride, end = i + W; i < end; i++) {
      const p = px[i]!;
      if (p !== was) {
        was = p;
        luma = (1081344 + (p & 255) * 11966 + ((p >> 8) & 255) * 40254 + ((p >> 16) & 255) * 4064) >> 16;
      }
      frame[out++] = luma;
    }
  }
  for (let y = 0; y < H; y += 2) {
    for (let i = y * stride, end = i + W; i < end; i += 2) {
      const a = px[i]!, b = px[i + 1]!, c = px[i + stride]!, d = px[i + stride + 1]!;
      if (a !== a0 || b !== b0 || c !== c0 || d !== d0) {
        (a0 = a), (b0 = b), (c0 = c), (d0 = d);
        const red = (a & 255) + (b & 255) + (c & 255) + (d & 255);
        const green = ((a >> 8) & 255) + ((b >> 8) & 255) + ((c >> 8) & 255) + ((d >> 8) & 255);
        const blue = ((a >> 16) & 255) + ((b >> 16) & 255) + ((c >> 16) & 255) + ((d >> 16) & 255);
        cb = (33685504 - red * 6596 - green * 22189 + blue * 28784) >> 18;
        cr = (33685504 + red * 28784 - green * 26145 - blue * 2639) >> 18;
      }
      frame[u++] = cb;
      frame[v++] = cr;
    }
  }
  return frame;
}

/** The film's page: the runtime alone, and a loop that draws, reads and posts one frame after the other. */
function capturePage(data: RaceData, opts: CaptureOptions, total: number): string {
  const runtime = readFileSync(join(packageRoot(), "assets/runtime.js"), "utf8");
  const { width, height } = evenSize(data);
  return `<!doctype html>
<meta charset="utf-8">
<style>${fontFaceCSS(data.theme)}</style>
<canvas id="race-canvas"></canvas>
<script>window.__RACE_EMBED__=true;window.__RACE__=${embedJSON({ ...data, film: filmOf(data, opts) })};</script>
<script>${runtime}</script>
<script>
const video = ${yuvFrame};
(async function () {
  const post = (what, body) => fetch(what, { method: "POST", body });
  try {
    while (!window.__RACE_READY__) await new Promise((next) => setTimeout(next, 5));
    const pixels = document.getElementById("race-canvas").getContext("2d");
    let shown = null;
    let sent = Promise.resolve();
    for (let i = 0; i < ${total}; i++) {
      const key = window.__RACE_RENDER__.renderFilm(i / ${data.fps});
      const body = key === shown ? null : video(pixels.getImageData(0, 0, ${data.width}, ${data.height}), ${width}, ${height});
      shown = key;
      // one frame is on its way while the next is drawn, never more: they arrive in order
      const answer = await sent;
      if (answer && !answer.ok) return;
      sent = post("frame", body);
    }
    await sent;
    // ffmpeg is still writing: stay until the renderer ends this browser, or is gone itself
    for (;;) {
      await new Promise((next) => setTimeout(next, 500));
      await fetch(location.href);
    }
  } catch (e) {
    // nobody there: the renderer was killed while this page ran, and the browser has to end by itself
    await post("error", String(e && e.message || e)).catch(() => window.close());
  }
})();
</script>
`;
}
