"use client";

import React, { useEffect, useRef, useState } from "react";
import { formatDuration } from "@/lib/data";
import { cn } from "@/lib/utils";

export interface Playback {
  /** Seconds. */
  current: number;
  /** Seconds; the track's real length once the audio has loaded. */
  duration: number;
  snippetStart: number;
  snippetEnd: number;
  /** True once the user has scrubbed/jumped: the snippet no longer loops. */
  free: boolean;
}

interface ScrubBarProps {
  playback: Playback;
  onSeek: (seconds: number) => void;
}

/**
 * Whole-track progress line at the top of the swipe card, with the snippet window highlighted.
 * Press and drag anywhere on it to scrub; the seek happens on release.
 *
 * All pointer handling is native and stops propagation at this element. The card's swipe and
 * tap-to-pause come from Motion, which listens for a native pointerdown on the card element
 * itself, so a React-level stopPropagation would be too late (React handles events at the root,
 * after the card's listener has run). The same stopPropagation also keeps React from seeing
 * these events, which is why there are no React pointer handlers here.
 */
export function ScrubBar({ playback, onSeek }: ScrubBarProps) {
  const hitRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  // Ratio 0..1 under the pointer while scrubbing; null when idle.
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const latest = useRef({ duration: playback.duration, onSeek });
  useEffect(() => {
    latest.current = { duration: playback.duration, onSeek };
  });

  useEffect(() => {
    const hit = hitRef.current;
    if (!hit) return;
    let activePointer: number | null = null;
    let ratio = 0;

    const ratioAt = (clientX: number) => {
      const rect = (lineRef.current ?? hit).getBoundingClientRect();
      return rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0;
    };
    const onDown = (e: PointerEvent) => {
      e.stopPropagation();
      if (e.button !== 0 || !latest.current.duration) return;
      e.preventDefault();
      activePointer = e.pointerId;
      hit.setPointerCapture(e.pointerId);
      ratio = ratioAt(e.clientX);
      setDragRatio(ratio);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== activePointer) return;
      e.stopPropagation();
      ratio = ratioAt(e.clientX);
      setDragRatio(ratio);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== activePointer) return;
      e.stopPropagation();
      activePointer = null;
      setDragRatio(null);
      latest.current.onSeek(ratio * latest.current.duration);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== activePointer) return;
      activePointer = null;
      setDragRatio(null);
    };
    // A click on the bar must not reach the card either (Motion's tap also listens there).
    const swallow = (e: Event) => e.stopPropagation();

    hit.addEventListener("pointerdown", onDown);
    hit.addEventListener("pointermove", onMove);
    hit.addEventListener("pointerup", onUp);
    hit.addEventListener("pointercancel", onCancel);
    hit.addEventListener("click", swallow);
    return () => {
      hit.removeEventListener("pointerdown", onDown);
      hit.removeEventListener("pointermove", onMove);
      hit.removeEventListener("pointerup", onUp);
      hit.removeEventListener("pointercancel", onCancel);
      hit.removeEventListener("click", swallow);
    };
  }, []);

  const { current, duration, snippetStart, snippetEnd, free } = playback;
  const scrubbing = dragRatio !== null;
  const playedRatio = scrubbing ? dragRatio : duration > 0 ? Math.min(1, current / duration) : 0;
  const pct = (seconds: number) => (duration > 0 ? (seconds / duration) * 100 : 0);

  return (
    // Invisible ~24px-tall grab strip around a 4px line; touch-action none so phones don't treat
    // a scrub as a scroll/back gesture.
    <div
      ref={hitRef}
      role="slider"
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(current)}
      className="group/scrub absolute top-0 inset-x-0 z-20 h-7 px-4 pt-3 cursor-pointer touch-none"
    >
      <div
        ref={lineRef}
        className={cn(
          "relative w-full rounded-full bg-white/20 transition-[height] duration-150",
          scrubbing ? "h-2" : "h-1 group-hover/scrub:h-1.5"
        )}
      >
        {/* Snippet window: fades once the user is listening freely */}
        <div
          className={cn("absolute inset-y-0 rounded-full bg-white/35 transition-opacity duration-500", free && "opacity-0")}
          style={{ left: `${pct(snippetStart)}%`, width: `${pct(snippetEnd) - pct(snippetStart)}%` }}
        />
        <div
          className={cn("absolute inset-y-0 left-0 rounded-full bg-white", !scrubbing && "transition-[width] duration-300 ease-linear")}
          style={{ width: `${playedRatio * 100}%` }}
        />
        <div
          className={cn(
            "absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.6)] transition-opacity",
            scrubbing ? "opacity-100" : "opacity-0 group-hover/scrub:opacity-100"
          )}
          style={{ left: `${playedRatio * 100}%` }}
        />
      </div>
      {scrubbing && (
        <div className="pointer-events-none absolute right-4 top-6 rounded-md bg-black/70 backdrop-blur-md px-2 py-0.5 text-[11px] font-mono text-white tabular-nums">
          {formatDuration(Math.round(dragRatio * duration))} / {formatDuration(Math.round(duration))}
        </div>
      )}
    </div>
  );
}
