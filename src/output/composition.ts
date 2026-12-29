import type { Film, RaceData } from "../core/types.js";

export interface CompositionOptions {
  /** basename (inside the project's assets/) of the music clip, e.g. "music.mp3" — the caller copies the file */
  musicSrc?: string;
  volume?: number;
  intro?: { duration?: number; title?: string; subtitle?: string };
  outro?: { duration?: number; title?: string; subtitle?: string };
  /** seconds the final frame stays on screen after the race (0-30); absent = no hold */
  hold?: number;
}

export interface CompositionTiming {
  /** intro card */
  intro: number;
  /** outro card */
  outro: number;
  /** the race tween: one frame interval per baked frame, then the hold */
  race: number;
  /** the part of `race` that holds the final frame */
  hold: number;
  /** the whole composition: intro + race + outro */
  total: number;
}

/**
 * Seconds with 6 decimals. The engine renders round(duration · fps) when that
 * is within 1e-3 of a whole number, else ceil. F/fps rarely is one (16 frames
 * at 15 fps = 1.0666…), so the stated length has to be close: at 3 decimals
 * 1.067 · 15 = 16.005 became 17 frames — one duplicate of the final frame.
 * 6 decimals keep the error under 1e-4 frames for every fps up to 120.
 */
const seconds = (n: number): number => Math.round(n * 1e6) / 1e6;
/** A scene length or the hold: seconds, clamped to 0-30. */
const sceneSeconds = (n: number | undefined): number => Math.max(0, Math.min(30, seconds(n ?? 0)));

/**
 * One timeline: [intro][race][outro], where the race clip is F/fps + hold.
 *
 * F is the number of baked frames. Each owns one frame interval, so the clip is
 * F/fps long — not `data.duration`, which is (F-1)/fps, the time of the last
 * frame. A clip only `data.duration` long made the renderer draw one frame
 * short, and the final values never reached the screen. The hold then keeps
 * that last frame up before the outro.
 */
export function compositionTiming(data: RaceData, opts: CompositionOptions = {}): CompositionTiming {
  // whole frames: an intro that ended half way through one would put every frame of the race on the edge between two
  const asked = sceneSeconds(opts.intro?.duration);
  const I = asked > 0 ? seconds(Math.max(1, Math.round(asked * data.fps)) / data.fps) : 0;
  const O = sceneSeconds(opts.outro?.duration);
  const H = sceneSeconds(opts.hold);
  const F = data.frames.length;
  const race = seconds((F > 0 ? F / data.fps : data.duration) + H);
  const total = seconds(I + race + O);
  return { intro: I, outro: O, race, hold: H, total };
}

/** What the runtime draws around the race (assets/runtime.js renderFilm): cards with their texts settled, and the length of the race with its hold. */
export function filmOf(data: RaceData, opts: CompositionOptions = {}): Film {
  const { intro, outro, race } = compositionTiming(data, opts);
  const thanks = "Thanks for watching";
  const last = opts.outro?.title || data.title;
  return {
    race,
    intro: intro > 0 ? { duration: intro, title: opts.intro?.title || data.title || "", subtitle: opts.intro?.subtitle || data.eyebrow || "" } : null,
    outro: outro > 0 ? { duration: outro, title: last || thanks, subtitle: opts.outro?.subtitle || data.source || (last ? thanks : "") } : null,
  };
}

/** Frames of the film: a length that is a whole number of frames give or take its rounding, else one more (the video engine's own rule). */
export function filmFrames(data: RaceData, opts: CompositionOptions = {}): number {
  const raw = compositionTiming(data, opts).total * data.fps;
  return Math.abs(raw - Math.round(raw)) <= 1e-3 ? Math.round(raw) : Math.ceil(raw);
}
