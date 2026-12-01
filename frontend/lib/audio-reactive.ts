"use client";

/**
 * Lightweight Web Audio bass-onset analyzer attached lazily to an HTMLAudioElement.
 *
 * Uses a WeakMap so `createMediaElementSource` is called at most once per `<audio>` element
 * (calling it twice on the same element throws per the Web Audio spec) and keeps a single
 * pre-allocated frequency buffer to avoid per-frame GC allocations.
 */

interface AudioGraph {
  context: AudioContext;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
  bassStartBin: number;
  bassEndBin: number;
}

const audioGraphs = new WeakMap<HTMLAudioElement, AudioGraph>();

const FFT_SIZE = 1024;
const BASS_MIN_HZ = 35;
const BASS_MAX_HZ = 175;

function getOrCreateGraph(audio: HTMLAudioElement): AudioGraph | null {
  const existing = audioGraphs.get(audio);
  if (existing) return existing;

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  try {
    const context = new AudioCtx();
    const source = context.createMediaElementSource(audio);
    const analyser = context.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.smoothingTimeConstant = 0.5;

    source.connect(analyser);
    analyser.connect(context.destination);

    const hzPerBin = context.sampleRate / analyser.fftSize;
    const bassStartBin = Math.max(1, Math.floor(BASS_MIN_HZ / hzPerBin));
    const bassEndBin = Math.min(
      analyser.frequencyBinCount - 1,
      Math.max(bassStartBin + 1, Math.ceil(BASS_MAX_HZ / hzPerBin))
    );

    const graph: AudioGraph = {
      context,
      analyser,
      bins: new Uint8Array(analyser.frequencyBinCount),
      bassStartBin,
      bassEndBin,
    };
    audioGraphs.set(audio, graph);
    return graph;
  } catch {
    return null;
  }
}

export interface BassSample {
  /** Adaptive onset pulse (0..1), peaking cleanly on kicks / bass hits and decaying smoothly. */
  pulse: number;
  /** Smoothed sustained bass level (0..1) for gentle organic swells between kicks. */
  sustained: number;
}

const AVERAGE_WINDOW_MS = 900;
const SUSTAINED_WINDOW_MS = 220;
const PULSE_DECAY_MS = 210;
const REFRACTORY_MS = 140;
const ONSET_RATIO = 1.18;
const FULL_STRENGTH_RATIO = 1.9;
const MIN_BASS_ENERGY = 0.08;

export class BassReactiveTracker {
  private averageEnergy = 0;
  private previousEnergy = 0;
  private sustained = 0;
  private pulse = 0;
  private lastTimestamp: number | null = null;
  private lastOnsetAt = Number.NEGATIVE_INFINITY;
  private readonly out: BassSample = { pulse: 0, sustained: 0 };

  sample(audio: HTMLAudioElement | null, now: number): BassSample {
    const elapsed = this.lastTimestamp === null ? 16 : Math.min(100, Math.max(0, now - this.lastTimestamp));
    this.lastTimestamp = now;

    this.pulse *= Math.exp(-elapsed / PULSE_DECAY_MS);
    if (this.pulse < 0.005) this.pulse = 0;

    if (!audio || audio.paused) {
      this.sustained *= Math.exp(-elapsed / SUSTAINED_WINDOW_MS);
      if (this.sustained < 0.005) this.sustained = 0;
      this.out.pulse = this.pulse;
      this.out.sustained = this.sustained;
      return this.out;
    }

    const graph = getOrCreateGraph(audio);
    if (!graph) {
      this.out.pulse = 0;
      this.out.sustained = 0;
      return this.out;
    }

    if (graph.context.state === "suspended") {
      graph.context.resume().catch(() => {});
    }

    graph.analyser.getByteFrequencyData(graph.bins);

    let sumSq = 0;
    const count = graph.bassEndBin - graph.bassStartBin + 1;
    for (let i = graph.bassStartBin; i <= graph.bassEndBin; i++) {
      const normalized = graph.bins[i] / 255;
      sumSq += normalized * normalized;
    }
    const bassEnergy = Math.sqrt(sumSq / count);

    const energyRatio = this.averageEnergy > 0.02 ? bassEnergy / this.averageEnergy : 0;
    const isRising = bassEnergy > this.previousEnergy;

    if (
      bassEnergy > MIN_BASS_ENERGY &&
      energyRatio > ONSET_RATIO &&
      isRising &&
      now - this.lastOnsetAt >= REFRACTORY_MS
    ) {
      const headroom = Math.min(
        1,
        Math.max(0, (energyRatio - ONSET_RATIO) / (FULL_STRENGTH_RATIO - ONSET_RATIO))
      );
      const strength = 0.4 + 0.6 * headroom;
      this.pulse = Math.max(this.pulse, strength);
      this.lastOnsetAt = now;
    }

    const avgAlpha = 1 - Math.exp(-elapsed / AVERAGE_WINDOW_MS);
    this.averageEnergy =
      this.averageEnergy === 0
        ? bassEnergy
        : this.averageEnergy + (bassEnergy - this.averageEnergy) * avgAlpha;

    const susAlpha = 1 - Math.exp(-elapsed / SUSTAINED_WINDOW_MS);
    this.sustained += (bassEnergy - this.sustained) * susAlpha;
    this.previousEnergy = bassEnergy;

    this.out.pulse = this.pulse;
    this.out.sustained = this.sustained;
    return this.out;
  }

  reset() {
    this.averageEnergy = 0;
    this.previousEnergy = 0;
    this.sustained = 0;
    this.pulse = 0;
    this.lastTimestamp = null;
    this.lastOnsetAt = Number.NEGATIVE_INFINITY;
  }
}
