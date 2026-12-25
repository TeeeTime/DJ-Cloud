"use client";

import type { BassReactivityData } from "@/lib/reactivity-cache";

/**
 * Turns a track's pre-computed bass reactivity (see lib/reactivity-cache.ts) into the two values the
 * ambient background reacts to, for any playback position. Pure function of time: seeking, pausing
 * and skipping need no special handling, and nothing runs through Web Audio.
 */

export interface BassSample {
  /** Kick pulse (0..1): rises just before each kick, then decays smoothly. */
  pulse: number;
  /** Sustained bass level (0..1) for gentle swells between kicks. */
  sustained: number;
}

/** How long a kick's pulse takes to fade (e-folding time, seconds). */
const PULSE_DECAY_S = 0.21;
/**
 * The pulse ramps up over this long *before* each kick, so it peaks on the beat instead of after
 * it (rendering a frame takes time too, and the eye forgives early far more than late).
 */
const PULSE_ATTACK_S = 0.03;
/** Kicks weaker than this (relative to the track's typical kick) don't pulse at all. */
const MIN_KICK_STRENGTH = 0.15;
/** Pulse height for the weakest counted kick; the track's typical kick reaches 1. */
const MIN_PULSE = 0.25;
/** Shifts the visuals against the audio, in seconds (positive = later). Tune by ear if needed. */
const TIMING_OFFSET_S = 0;
/** Kicks older than this no longer contribute anything visible (exp(-5) < 1%). */
const PULSE_LOOKBACK_S = PULSE_DECAY_S * 5;

/** Index of the first kick at or after `time` (binary search). */
function firstKickFrom(kickTimes: Float64Array, time: number): number {
  let lo = 0;
  let hi = kickTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (kickTimes[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function kickPulse(strength: number): number {
  return strength < MIN_KICK_STRENGTH ? 0 : MIN_PULSE + (1 - MIN_PULSE) * Math.min(1, strength);
}

export function sampleBass(data: BassReactivityData, mediaTime: number, out: BassSample): BassSample {
  const t = mediaTime - TIMING_OFFSET_S;
  const { kickTimes, kickStrengths, sustained, framesPerSecond } = data;

  // Strongest contribution of the kicks around t: the upcoming one ramping in, past ones decaying.
  let pulse = 0;
  const end = firstKickFrom(kickTimes, t + PULSE_ATTACK_S);
  for (let k = end - 1; k >= 0; k--) {
    const dt = t - kickTimes[k];
    if (dt > PULSE_LOOKBACK_S) break;
    const height = kickPulse(kickStrengths[k]);
    const value = dt < 0 ? height * (1 + dt / PULSE_ATTACK_S) : height * Math.exp(-dt / PULSE_DECAY_S);
    if (value > pulse) pulse = value;
  }

  // Sustained level, linearly interpolated between frames.
  let level = 0;
  if (sustained.length > 0) {
    const position = Math.max(0, t * framesPerSecond);
    const i = Math.min(sustained.length - 1, Math.floor(position));
    const next = Math.min(sustained.length - 1, i + 1);
    const frac = Math.min(1, position - i);
    level = sustained[i] + (sustained[next] - sustained[i]) * frac;
  }

  out.pulse = pulse;
  out.sustained = level;
  return out;
}

/**
 * `HTMLMediaElement.currentTime` advances in coarse steps in some browsers (tens of ms), which would
 * make a sharp pulse visibly stutter. Between steps, this extrapolates from the last reported value
 * with the wall clock; a real seek or a jump is picked up immediately.
 */
export class MediaClock {
  private lastMediaTime = -1;
  private lastWallTime = 0;

  read(audio: HTMLAudioElement, now: number): number {
    const reported = audio.currentTime;
    if (reported !== this.lastMediaTime || audio.paused) {
      this.lastMediaTime = reported;
      this.lastWallTime = now;
      return reported;
    }
    // Same value as last frame: extrapolate, but never more than 100 ms past the reported time.
    const elapsed = Math.min(0.1, ((now - this.lastWallTime) / 1000) * audio.playbackRate);
    return reported + elapsed;
  }

  reset() {
    this.lastMediaTime = -1;
  }
}
