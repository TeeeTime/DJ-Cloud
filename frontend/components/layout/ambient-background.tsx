"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Kawarp from "@kawarp/core";
import { usePlayer } from "@/components/providers/player-provider";
import { useCover } from "@/lib/cover-cache";
import { BassReactiveTracker } from "@/lib/audio-reactive";
import type { Track } from "@/lib/data";

const AMBIENT_PALETTES = [
  ["#7c3aed", "#2563eb", "#06b6d4", "#db2777"], // Violet / Cobalt / Cyan / Pink
  ["#4f46e5", "#9333ea", "#e11d48", "#0284c7"], // Indigo / Purple / Rose / Sky
  ["#0891b2", "#059669", "#3b82f6", "#7c3aed"], // Cyan / Emerald / Blue / Violet
  ["#db2777", "#ea580c", "#9333ea", "#06b6d4"], // Pink / Orange / Purple / Cyan
  ["#0d9488", "#4338ca", "#0284c7", "#a855f7"], // Teal / Deep Indigo / Sky / Purple
  ["#e11d48", "#7c3aed", "#2563eb", "#d97706"], // Crimson / Violet / Cobalt / Amber
] as const;

// Shown until the first play of a page load (see AmbientBackground). Kawarp's gradient loader
// takes a colour list; an all-black one renders a plain black field.
const BLACK_PALETTE = ["#000000", "#000000", "#000000", "#000000"];

// Matches the opacity transition when toggling ambient mode and Kawarp's crossfade duration.
const FADE_MS = 1000;

// If a track's cover takes longer than this to arrive, fall back to its palette gradient so the
// background doesn't stay blank indefinitely (the cover will still crossfade in once it arrives).
const READY_TIMEOUT_MS = 4000;

// Cap the WebGL render width (in CSS pixels, ignoring HiDPI DPR): the shader draws a heavily
// Kawase-blurred fluid gradient, so rendering above 1280px wide burns extra fragment work on 4K
// and Retina displays with no visible improvement.
const MAX_RENDER_WIDTH = 1280;

const SCALE_LERP_ATTACK = 0.35;
const SCALE_LERP_RELEASE = 0.08;

function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * t;
}

interface AmbientVisuals {
  warpIntensity: number;
  blurPasses: number;
  baseSpeed: number;
  saturation: number;
  canvasOpacity: number;
  vignetteCenter: number;
  vignetteMid: number;
  vignetteEdge: number;
  audioSpeedBoost: number;
  audioScaleBoost: number;
  audioSustainedScale: number;
}

/**
 * Maps a single 0..100 intensity slider smoothly from Subtle (0) to Flashy (100).
 * Keeps readability intact at all levels while scaling fluidity, structure, color richness,
 * and bass reactivity organically together.
 */
function computeAmbientVisuals(intensity: number): AmbientVisuals {
  const t = Math.min(1, Math.max(0, intensity / 100));
  return {
    warpIntensity: lerp(0.55, 1.0, Math.pow(t, 0.7)),
    blurPasses: Math.round(lerp(9, 4, t)),
    baseSpeed: lerp(0.45, 2.2, t),
    saturation: lerp(1.2, 2.15, t),
    canvasOpacity: lerp(0.7, 1.0, t),
    vignetteCenter: lerp(0.42, 0.14, t),
    vignetteMid: lerp(0.64, 0.34, t),
    vignetteEdge: lerp(0.9, 0.7, t),
    audioSpeedBoost: lerp(1.3, 4.6, t),
    audioScaleBoost: lerp(0.03, 0.15, t),
    audioSustainedScale: lerp(0.01, 0.045, t),
  };
}

function getTrackPalette(trackId?: number, title?: string): string[] {
  if (!trackId && !title) return [...AMBIENT_PALETTES[0]];
  let hash = trackId ?? 0;
  if (title) {
    for (let i = 0; i < title.length; i++) {
      hash = (hash * 31 + title.charCodeAt(i)) | 0;
    }
  }
  const index = Math.abs(hash) % AMBIENT_PALETTES.length;
  return [...AMBIENT_PALETTES[index]];
}

// 128px matches Kawarp's internal Kawase blur resolution (BLUR_SIZE = 128) and shares the
// cover cache with the bottom player.
const AMBIENT_COVER_SIZE = 128;

function toSquareCoverSource(img: HTMLImageElement): TexImageSource {
  const { naturalWidth: width, naturalHeight: height } = img;
  if (width === height) return img;

  // Defense-in-depth center-crop (matching CSS object-cover) in case a non-square image slips
  // through from an older browser cache or a format the backend's ImageIO could not decode.
  const side = Math.min(width, height);
  const target = Math.min(side, AMBIENT_COVER_SIZE);
  const sx = Math.floor((width - side) / 2);
  const sy = Math.floor((height - side) / 2);

  const canvas = document.createElement("canvas");
  canvas.width = target;
  canvas.height = target;
  const ctx = canvas.getContext("2d");
  if (!ctx) return img;

  ctx.drawImage(img, sx, sy, side, side, 0, 0, target, target);
  return canvas;
}

function sizeCanvasToContainer(canvas: HTMLCanvasElement, container: HTMLElement) {
  const rect = container.getBoundingClientRect();
  const cssWidth = Math.max(1, rect.width);
  const cssHeight = Math.max(1, rect.height);
  const scale = Math.min(1, MAX_RENDER_WIDTH / cssWidth);
  const nextWidth = Math.max(1, Math.round(cssWidth * scale));
  const nextHeight = Math.max(1, Math.round(cssHeight * scale));
  if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
    canvas.width = nextWidth;
    canvas.height = nextHeight;
    return true;
  }
  return false;
}

/**
 * Static fallback used only if WebGL initialization fails on a device/browser.
 */
function StaticPaletteFallback({ track }: { track: Track | null }) {
  const [c1, c2, c3, c4] = getTrackPalette(track?.id, track?.title);
  return (
    <div className="absolute inset-0 bg-black">
      <div
        className="absolute w-[65%] h-[65%] -top-[10%] -left-[10%] rounded-full"
        style={{ background: `radial-gradient(circle, ${c1} 0%, transparent 70%)` }}
      />
      <div
        className="absolute w-[70%] h-[70%] -bottom-[10%] -right-[10%] rounded-full"
        style={{ background: `radial-gradient(circle, ${c2} 0%, transparent 70%)` }}
      />
      <div
        className="absolute w-[60%] h-[60%] top-[20%] left-[20%] rounded-full"
        style={{ background: `radial-gradient(circle, ${c3} 0%, transparent 65%)` }}
      />
      <div
        className="absolute w-[55%] h-[55%] top-[10%] right-[10%] rounded-full"
        style={{ background: `radial-gradient(circle, ${c4} 0%, transparent 70%)` }}
      />
    </div>
  );
}

function AmbientShaderLayer({
  track,
  revealed,
  isVisible,
  isPlaying,
  intensity,
  audioReactive,
  audioRef,
}: {
  track: Track | null;
  /** False until the first play: Kawarp shows black, then crossfades to the track like a track change. */
  revealed: boolean;
  isVisible: boolean;
  isPlaying: boolean;
  intensity: number;
  audioReactive: boolean;
  audioRef: React.RefObject<HTMLAudioElement | null>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const kawarpRef = useRef<Kawarp | null>(null);
  const bassTrackerRef = useRef<BassReactiveTracker | null>(null);

  const [ready, setReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);

  const visuals = useMemo(() => computeAmbientVisuals(intensity), [intensity]);
  const visualsRef = useRef(visuals);
  useEffect(() => {
    visualsRef.current = visuals;
  }, [visuals]);

  const hasLoadedOnceRef = useRef(false);
  const lastAppliedSourceRef = useRef<string | null>(null);
  const transitionStopTimerRef = useRef<number | null>(null);
  const audioRafRef = useRef<number | null>(null);
  const currentScaleRef = useRef(1.0);
  const isPlayingRef = useRef(isPlaying);
  const isVisibleRef = useRef(isVisible);
  const audioReactiveRef = useRef(audioReactive);
  const reducedMotionRef = useRef(false);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    isVisibleRef.current = isVisible;
  }, [isVisible]);

  useEffect(() => {
    audioReactiveRef.current = audioReactive;
  }, [audioReactive]);

  const coverSrc = useCover(track?.id, track?.coverVersion ?? 0, AMBIENT_COVER_SIZE);

  const clearTransitionStopTimer = useCallback(() => {
    if (transitionStopTimerRef.current !== null) {
      window.clearTimeout(transitionStopTimerRef.current);
      transitionStopTimerRef.current = null;
    }
  }, []);

  const stopAudioLoop = useCallback(() => {
    if (audioRafRef.current !== null) {
      cancelAnimationFrame(audioRafRef.current);
      audioRafRef.current = null;
    }
    bassTrackerRef.current?.reset();
    currentScaleRef.current = 1.0;
    if (kawarpRef.current) {
      kawarpRef.current.scale = 1.0;
    }
  }, []);

  const shouldAnimateContinuously = useCallback(() => {
    return (
      isPlayingRef.current &&
      isVisibleRef.current &&
      !document.hidden &&
      !reducedMotionRef.current
    );
  }, []);

  const startAudioLoop = useCallback(() => {
    if (audioRafRef.current !== null) return;
    if (!bassTrackerRef.current) {
      bassTrackerRef.current = new BassReactiveTracker();
    }

    const tick = (now: number) => {
      const kawarp = kawarpRef.current;
      if (!kawarp || !shouldAnimateContinuously() || !audioReactiveRef.current) {
        audioRafRef.current = null;
        return;
      }

      const v = visualsRef.current;
      const { pulse, sustained } = bassTrackerRef.current!.sample(audioRef.current, now);

      const speedMultiplier = 1 + pulse * v.audioSpeedBoost + sustained * 0.45;
      kawarp.animationSpeed = v.baseSpeed * speedMultiplier;

      const targetScale = 1 + pulse * v.audioScaleBoost + sustained * v.audioSustainedScale;
      const factor = targetScale > currentScaleRef.current ? SCALE_LERP_ATTACK : SCALE_LERP_RELEASE;
      currentScaleRef.current += (targetScale - currentScaleRef.current) * factor;
      if (Math.abs(currentScaleRef.current - 1) < 0.0005 && targetScale === 1) {
        currentScaleRef.current = 1;
      }
      kawarp.scale = currentScaleRef.current;

      audioRafRef.current = requestAnimationFrame(tick);
    };

    audioRafRef.current = requestAnimationFrame(tick);
  }, [audioRef, shouldAnimateContinuously]);

  const syncLoopState = useCallback(
    (forceTransitionWindow = false) => {
      const kawarp = kawarpRef.current;
      if (!kawarp || !hasLoadedOnceRef.current) return;

      if (shouldAnimateContinuously()) {
        clearTransitionStopTimer();
        kawarp.animationSpeed = visualsRef.current.baseSpeed;
        kawarp.start();
        if (audioReactiveRef.current) {
          startAudioLoop();
        } else {
          stopAudioLoop();
        }
        return;
      }

      stopAudioLoop();

      if (forceTransitionWindow && !document.hidden) {
        // Let the GPU crossfade finish smoothly even when paused or under reduced-motion,
        // without warping, then stop the rAF loop completely so idle GPU usage stays at 0%.
        clearTransitionStopTimer();
        kawarp.animationSpeed = 0;
        kawarp.start();
        transitionStopTimerRef.current = window.setTimeout(() => {
          transitionStopTimerRef.current = null;
          if (!shouldAnimateContinuously()) {
            kawarpRef.current?.stop();
          }
        }, FADE_MS + 100);
        return;
      }

      if (transitionStopTimerRef.current === null) {
        kawarp.stop();
      }
    },
    [clearTransitionStopTimer, shouldAnimateContinuously, startAudioLoop, stopAudioLoop]
  );

  const notifySourceApplied = useCallback(
    (isInitialFrame: boolean) => {
      const kawarp = kawarpRef.current;
      if (!kawarp) return;

      hasLoadedOnceRef.current = true;
      setReady(true);

      if (isInitialFrame) {
        kawarp.renderFrame();
        syncLoopState(false);
      } else {
        syncLoopState(true);
      }
    },
    [syncLoopState]
  );

  // Initialize WebGL / Kawarp once per mount (mounted only while ambient mode is active).
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = motionQuery.matches;

    sizeCanvasToContainer(canvas, container);

    let disposed = false;
    let kawarp: Kawarp;
    try {
      const v = visualsRef.current;
      const highPrecisionOutput = window.matchMedia("(dynamic-range: high)").matches;
      kawarp = new Kawarp(canvas, {
        warpIntensity: v.warpIntensity,
        blurPasses: v.blurPasses,
        animationSpeed: v.baseSpeed,
        transitionDuration: FADE_MS,
        saturation: v.saturation,
        dithering: 0.008,
        scale: 1.0,
        highPrecisionOutput,
      });
    } catch {
      queueMicrotask(() => {
        if (disposed) return;
        setWebglFailed(true);
        setReady(true);
      });
      return () => {
        disposed = true;
      };
    }

    kawarpRef.current = kawarp;

    const handleResize = () => {
      if (!kawarpRef.current || !canvasRef.current || !containerRef.current) return;
      if (sizeCanvasToContainer(canvasRef.current, containerRef.current)) {
        kawarpRef.current.resize();
        if (hasLoadedOnceRef.current && !shouldAnimateContinuously()) {
          kawarpRef.current.renderFrame();
        }
      }
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    const handleVisibilityChange = () => syncLoopState(false);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const handleMotionChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
      syncLoopState(false);
    };
    motionQuery.addEventListener("change", handleMotionChange);

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      clearTransitionStopTimer();
      stopAudioLoop();
      kawarpRef.current?.stop();
    };
    canvas.addEventListener("webglcontextlost", handleContextLost);

    return () => {
      disposed = true;
      clearTransitionStopTimer();
      stopAudioLoop();
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      motionQuery.removeEventListener("change", handleMotionChange);
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      kawarp.dispose();
      kawarpRef.current = null;
      hasLoadedOnceRef.current = false;
      lastAppliedSourceRef.current = null;
    };
  }, [clearTransitionStopTimer, shouldAnimateContinuously, stopAudioLoop, syncLoopState]);

  // Apply intensity slider changes live to Kawarp (including immediate preview while paused).
  useEffect(() => {
    const kawarp = kawarpRef.current;
    if (!kawarp) return;

    kawarp.warpIntensity = visuals.warpIntensity;
    kawarp.saturation = visuals.saturation;
    if (kawarp.blurPasses !== visuals.blurPasses) {
      kawarp.blurPasses = visuals.blurPasses;
    }
    if (!audioReactiveRef.current && shouldAnimateContinuously()) {
      kawarp.animationSpeed = visuals.baseSpeed;
    }
    if (hasLoadedOnceRef.current && !shouldAnimateContinuously()) {
      kawarp.renderFrame();
    }
  }, [visuals, shouldAnimateContinuously]);

  // Keep rAF playback & audio-reactivity state synced with play/pause, visibility, and toggle.
  useEffect(() => {
    syncLoopState(false);
  }, [isPlaying, isVisible, audioReactive, syncLoopState]);

  // Feed the current track's cover (or deterministic palette gradient if coverless) into Kawarp.
  useEffect(() => {
    const kawarp = kawarpRef.current;
    if (!kawarp || !track || webglFailed) return;

    // Before the first play: plain black. Revealing later goes through the normal source change
    // below, so it gets exactly the same Kawarp crossfade as switching tracks.
    if (!revealed) {
      if (lastAppliedSourceRef.current !== "black") {
        const isInitial = !hasLoadedOnceRef.current;
        lastAppliedSourceRef.current = "black";
        kawarp.loadGradient(BLACK_PALETTE, 135);
        notifySourceApplied(isInitial);
      }
      return;
    }

    let cancelled = false;

    const applyGradientFallback = () => {
      if (cancelled || !kawarpRef.current) return;
      const palette = getTrackPalette(track.id, track.title);
      const sourceKey = `gradient:${track.id}:${palette.join(",")}`;
      if (lastAppliedSourceRef.current === sourceKey) return;
      const isInitial = !hasLoadedOnceRef.current;
      lastAppliedSourceRef.current = sourceKey;
      kawarpRef.current.loadGradient(palette, 135);
      notifySourceApplied(isInitial);
    };

    // Track has no cover (or cover fetch failed): use palette gradient immediately.
    if (coverSrc === null) {
      applyGradientFallback();
      return () => {
        cancelled = true;
      };
    }

    // Cover is still being fetched: wait up to READY_TIMEOUT_MS before falling back to gradient
    // so tracks with covers never briefly flash the fallback palette.
    if (coverSrc === undefined) {
      const timeout = window.setTimeout(applyGradientFallback, READY_TIMEOUT_MS);
      return () => {
        cancelled = true;
        window.clearTimeout(timeout);
      };
    }

    // Cover blob URL is ready: decode via HTMLImageElement with cancellation guard so rapid track
    // skips cannot apply an older track's artwork out of order.
    const sourceKey = `cover:${track.id}:${track.coverVersion}:${coverSrc}`;
    if (lastAppliedSourceRef.current === sourceKey) {
      return () => {
        cancelled = true;
      };
    }

    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (cancelled || !kawarpRef.current || !img.naturalWidth || !img.naturalHeight) return;
      const isInitial = !hasLoadedOnceRef.current;
      lastAppliedSourceRef.current = sourceKey;
      kawarpRef.current.loadImageElement(toSquareCoverSource(img));
      notifySourceApplied(isInitial);
    };
    img.onerror = () => {
      applyGradientFallback();
    };
    img.src = coverSrc;

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [track, revealed, coverSrc, webglFailed, notifySourceApplied]);

  return (
    <div
      ref={containerRef}
      className={`absolute inset-0 transition-opacity duration-1000 ${
        isVisible && ready ? "opacity-100" : "opacity-0"
      }`}
    >
      {webglFailed ? (
        // No WebGL, no crossfade: the static fallback just stays black until the first play.
        revealed ? <StaticPaletteFallback track={track} /> : null
      ) : (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="block w-full h-full transition-opacity duration-300"
          style={{ opacity: visuals.canvasOpacity }}
        />
      )}

      {/* Subtle darkening vignette overlay so texts, tables, and buttons stay crisp and readable */}
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(ellipse at center, rgba(0,0,0,${visuals.vignetteCenter.toFixed(2)}) 0%, rgba(0,0,0,${visuals.vignetteMid.toFixed(2)}) 60%, rgba(0,0,0,${visuals.vignetteEdge.toFixed(2)}) 100%)`,
        }}
      />
    </div>
  );
}

export function AmbientBackground() {
  const {
    currentTrack,
    ambientMode,
    ambientIntensity,
    ambientAudioReactive,
    isPlaying,
    audioRef,
  } = usePlayer();

  // The provider pre-selects the first playable library track on load, but that track isn't
  // "playing" yet: the ambient shows black until the first play of this page load, then
  // crossfades to the track exactly like a track change (see AmbientShaderLayer's `revealed`).
  // Never resets, so pausing later keeps the ambient. Lives here, in the app shell, so client-side
  // navigation doesn't reset it either — only a full page load does.
  const [hasPlayed, setHasPlayed] = useState(false);
  if (isPlaying && !hasPlayed) {
    setHasPlayed(true);
  }

  const isVisible = ambientMode && !!currentTrack;

  // Only keep the WebGL context and GPU framebuffers alive while ambient mode is active
  // (plus the fade-out window when turning it off).
  const [layerMounted, setLayerMounted] = useState(isVisible);
  if (isVisible && !layerMounted) {
    setLayerMounted(true);
  }

  useEffect(() => {
    if (isVisible || !layerMounted) return;
    const timeout = window.setTimeout(() => setLayerMounted(false), FADE_MS);
    return () => window.clearTimeout(timeout);
  }, [isVisible, layerMounted]);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none -z-10 overflow-hidden select-none bg-black"
    >
      {layerMounted && (
        <AmbientShaderLayer
          track={currentTrack ?? null}
          revealed={hasPlayed}
          isVisible={isVisible}
          isPlaying={isPlaying}
          intensity={ambientIntensity}
          audioReactive={ambientAudioReactive}
          audioRef={audioRef}
        />
      )}
    </div>
  );
}
