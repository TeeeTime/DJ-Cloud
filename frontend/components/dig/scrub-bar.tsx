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
  peaks: number[] | null;
  hasDropDetection: boolean;
  onSeek: (seconds: number) => void;
}

/**
 * Scrubbable studio-monochrome waveform bar with a crisp white playhead needle.
 * All pointer handling is native and stops propagation so scrubbing never triggers card swipe.
 */
export function ScrubBar({ playback, peaks, hasDropDetection, onSeek }: ScrubBarProps) {
  const hitRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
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
      const rect = (trackRef.current ?? hit).getBoundingClientRect();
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
  const playedRatio = scrubbing ? dragRatio : duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0;
  const startRatio = duration > 0 ? Math.min(1, Math.max(0, snippetStart / duration)) : 0;
  const endRatio = duration > 0 ? Math.min(1, Math.max(startRatio, snippetEnd / duration)) : 0;
  const displaySeconds = scrubbing ? Math.round(dragRatio * duration) : Math.round(current);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks || peaks.length === 0) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);

    // Subtle translucent marker band behind the 30s snippet/drop window.
    if (!free && endRatio > startRatio) {
      const sx = startRatio * width;
      const sw = (endRatio - startRatio) * width;
      ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
      ctx.fillRect(sx, 0, sw, height);
    }

    const count = peaks.length;
    const slot = width / count;
    const barW = Math.max(1.5 * dpr, slot * 0.58);
    const radius = barW / 2;
    const minH = 2.5 * dpr;
    const maxH = height - 4 * dpr;
    const centerY = height / 2;

    for (let i = 0; i < count; i++) {
      const barRatio = (i + 0.5) / count;
      const amp = Math.max(0, Math.min(100, peaks[i])) / 100;
      const barH = Math.max(minH, amp * maxH);
      const x = i * slot + (slot - barW) / 2;
      const y = centerY - barH / 2;

      const isPlayed = barRatio <= playedRatio;
      const inSnippet = !free && barRatio >= startRatio && barRatio <= endRatio;

      if (isPlayed) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      } else if (inSnippet) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
      } else {
        ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
      }

      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, radius);
      ctx.fill();
    }

    // Crisp white playhead needle.
    const headX = Math.max(dpr, Math.min(width - dpr, playedRatio * width));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(headX - dpr, 0, 2 * dpr, height);
  }, [peaks, playedRatio, startRatio, endRatio, free, scrubbing]);

  const pct = (seconds: number) => (duration > 0 ? (seconds / duration) * 100 : 0);

  return (
    <div
      ref={hitRef}
      role="slider"
      aria-label="Seek waveform"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(current)}
      className="group/scrub relative z-20 cursor-pointer touch-none select-none py-1"
    >
      <div ref={trackRef} className="relative w-full">
        {peaks && peaks.length > 0 ? (
          <canvas ref={canvasRef} className="block h-9 w-full rounded" />
        ) : (
          <div className="flex h-6 items-center">
            <div
              className={cn(
                "relative w-full rounded-full bg-white/20 transition-[height] duration-150",
                scrubbing ? "h-2" : "h-1 group-hover/scrub:h-1.5"
              )}
            >
              <div
                className={cn(
                  "absolute inset-y-0 rounded-full bg-white/35 transition-opacity duration-500",
                  free && "opacity-0"
                )}
                style={{ left: `${pct(snippetStart)}%`, width: `${pct(snippetEnd) - pct(snippetStart)}%` }}
              />
              <div
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full bg-white",
                  !scrubbing && "transition-[width] duration-300 ease-linear"
                )}
                style={{ width: `${playedRatio * 100}%` }}
              />
              <div
                className={cn(
                  "absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-opacity",
                  scrubbing ? "opacity-100" : "opacity-0 group-hover/scrub:opacity-100"
                )}
                style={{ left: `${playedRatio * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-400">
        <span className={cn(scrubbing ? "text-white font-semibold" : "text-zinc-300")}>
          {formatDuration(displaySeconds)}
        </span>
        {!free && (
          <span className="uppercase tracking-[0.16em] text-zinc-400">
            {hasDropDetection ? "Drop cue" : "Snippet"}
          </span>
        )}
        <span>{formatDuration(Math.round(duration))}</span>
      </div>
    </div>
  );
}
