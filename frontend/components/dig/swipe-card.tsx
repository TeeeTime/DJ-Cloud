"use client";

import React from "react";
import { animate, motion, PanInfo, useMotionValue, useTransform } from "motion/react";
import { Disc3, Shuffle, Sparkles, Target } from "lucide-react";
import { useCover } from "@/lib/cover-cache";
import { cn } from "@/lib/utils";
import type { DigItem, SwipeDirection } from "@/components/dig/dig-types";
import { Playback, ScrubBar } from "@/components/dig/scrub-bar";

const SWIPE_DISTANCE = 120;
const SWIPE_VELOCITY = 650;

/** Exit/enter animation per direction — used by the deck's AnimatePresence `custom`. */
export const cardVariants = {
  enter: (dir: SwipeDirection | null) => ({
    x: dir === "add" ? 520 : dir === "skip" ? -520 : 0,
    rotate: dir === "add" ? 22 : dir === "skip" ? -22 : 0,
    opacity: 0,
    scale: dir ? 1 : 0.92,
  }),
  exit: (dir: SwipeDirection | null) => ({
    x: dir === "add" ? 620 : -620,
    y: 36,
    rotate: dir === "add" ? 26 : -26,
    opacity: 0,
    transition: { duration: 0.34, ease: [0.32, 0.72, 0, 1] as const },
  }),
};

const TIER_META = {
  DIRECT: { icon: Target },
  SIBLING: { icon: Sparkles },
  WILDCARD: { icon: Shuffle },
} as const;

function tierLabel(item: DigItem): string {
  if (item.tier === "DIRECT") return item.matchedGenre ? `${item.matchedGenre} match` : "Genre match";
  if (item.tier === "SIBLING") return item.viaGenre ? `Related to ${item.viaGenre}` : "Related genre";
  return "Wildcard";
}

/** Subtle monochrome vinyl-slate fallback for tracks without cover art. */
function fallbackGradient(id: number): string {
  const shade = 14 + ((id * 7) % 10);
  return `radial-gradient(circle at 30% 25%, hsl(0 0% ${shade + 8}%), transparent 60%), #09090b`;
}

function bpmDeltaLabel(trackBpm: number | null, playlistAvgBpm: number | null): string | null {
  if (!trackBpm || !playlistAvgBpm) return null;
  const diff = trackBpm - playlistAvgBpm;
  if (Math.abs(diff) <= 8) {
    return diff === 0 ? "±0" : `${diff > 0 ? "+" : ""}${diff}`;
  }
  return null;
}

interface SwipeCardProps {
  item: DigItem;
  /** 0 = top (interactive), 1 and 2 = stacked behind it. */
  stackIndex: number;
  /** Set for a card restored by undo: it enters from this side instead of fading in. */
  enterFrom: SwipeDirection | null;
  isPlaying: boolean;
  /** Whole-track position + snippet window; top card only. */
  playback: Playback | null;
  onSeek: (seconds: number) => void;
  onDecide: (dir: SwipeDirection) => void;
  onTogglePlay: () => void;
}

export function SwipeCard({ item, stackIndex, enterFrom, isPlaying, playback, onSeek, onDecide, onTogglePlay }: SwipeCardProps) {
  const isTop = stackIndex === 0;
  const { track } = item;
  const cover = useCover(track.id, track.coverVersion, 512);

  const x = useMotionValue(0);
  const rotate = useTransform(x, [-260, 260], [-16, 16]);
  const addOpacity = useTransform(x, [20, SWIPE_DISTANCE], [0, 1]);
  const skipOpacity = useTransform(x, [-SWIPE_DISTANCE, -20], [1, 0]);
  const shadow = useTransform(
    x,
    [-160, 0, 160],
    [
      "0 24px 60px -12px rgba(244,63,94,0.32)",
      "0 24px 60px -15px rgba(0,0,0,0.85)",
      "0 24px 60px -12px rgba(16,185,129,0.32)",
    ]
  );

  const draggedRef = React.useRef(false);

  const handleDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x > SWIPE_DISTANCE || info.velocity.x > SWIPE_VELOCITY) {
      if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
      onDecide("add");
    } else if (info.offset.x < -SWIPE_DISTANCE || info.velocity.x < -SWIPE_VELOCITY) {
      if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
      onDecide("skip");
    } else {
      animate(x, 0, { type: "spring", stiffness: 500, damping: 32 });
    }
  };

  const TierIcon = TIER_META[item.tier].icon;
  const bpmDelta = bpmDeltaLabel(track.bpm, item.playlistAvgBpm);

  return (
    <motion.div
      className="absolute inset-0 select-none"
      style={{ zIndex: 10 - stackIndex, x, rotate }}
      variants={cardVariants}
      custom={enterFrom}
      initial="enter"
      animate={{
        x: 0,
        rotate: 0,
        opacity: stackIndex > 2 ? 0 : 1 - stackIndex * 0.25,
        scale: 1 - stackIndex * 0.05,
        y: stackIndex * 18,
        transition: { type: "spring", stiffness: 260, damping: 26 },
      }}
      exit="exit"
      drag={isTop ? "x" : false}
      dragElastic={0.9}
      dragMomentum={false}
      onDragStart={() => { draggedRef.current = true; }}
      onDragEnd={handleDragEnd}
      onTap={() => {
        if (isTop && !draggedRef.current) onTogglePlay();
        draggedRef.current = false;
      }}
      whileTap={isTop ? { cursor: "grabbing" } : undefined}
    >
      <motion.div
        className={cn(
          "relative h-full w-full overflow-hidden rounded-3xl border border-white/10 bg-zinc-950",
          isTop ? "cursor-grab" : "pointer-events-none"
        )}
        style={{ boxShadow: isTop ? shadow : undefined }}
      >
        {/* Artwork */}
        <div className="absolute inset-0" style={{ background: fallbackGradient(track.id) }} />
        {cover === null && (
          <div className="absolute inset-0 flex items-center justify-center pb-24">
            <Disc3 className={cn("w-36 h-36 text-white/10", isTop && isPlaying && "animate-[spin_6s_linear_infinite]")} />
          </div>
        )}
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        )}

        {/* Top scrim for clean legibility over bright covers */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/65 via-black/25 to-transparent" />

        {/* Tier pill + subtle spinning disc */}
        <div className="absolute top-4 left-4 right-4 flex items-start justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/45 px-2.5 py-1 text-[11px] font-medium text-zinc-100 backdrop-blur-md">
            <TierIcon className="w-3 h-3 text-zinc-300" />
            <span className="truncate max-w-[14rem]">{tierLabel(item)}</span>
          </span>
          {isTop && (
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45 backdrop-blur-md border border-white/10">
              <Disc3 className={cn("w-4 h-4 text-white/80", isPlaying && "animate-[spin_2s_linear_infinite]")} />
            </span>
          )}
        </div>

        {/* Swipe stamps */}
        {isTop && (
          <>
            <motion.div style={{ opacity: addOpacity }} className="pointer-events-none absolute top-20 left-6 -rotate-12 rounded-xl border-4 border-emerald-400 px-4 py-1 text-3xl font-black tracking-widest text-emerald-400 bg-black/35 backdrop-blur-sm">
              ADD
            </motion.div>
            <motion.div style={{ opacity: skipOpacity }} className="pointer-events-none absolute top-20 right-6 rotate-12 rounded-xl border-4 border-rose-500 px-4 py-1 text-3xl font-black tracking-widest text-rose-500 bg-black/35 backdrop-blur-sm">
              SKIP
            </motion.div>
          </>
        )}

        {/* Bottom info + integrated Waveform ScrubBar */}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/90 to-transparent px-5 pb-5 pt-28">
          {isTop && playback && (
            <div className="mb-3">
              <ScrubBar
                playback={playback}
                peaks={item.waveformPeaks}
                hasDropDetection={item.hasDropDetection}
                onSeek={onSeek}
              />
            </div>
          )}

          <h2 className="text-2xl font-black tracking-tight text-white leading-tight line-clamp-2" title={track.title}>
            {track.title}
          </h2>
          <p className="mt-1 text-sm text-zinc-300 truncate">{track.artist || "Unknown artist"}</p>

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {track.bpm ? (
              <span
                className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-mono font-semibold text-white"
                title={item.playlistAvgBpm ? `Crate median: ${item.playlistAvgBpm} BPM` : undefined}
              >
                {track.bpm} BPM
                {bpmDelta && <span className="text-zinc-400">{bpmDelta}</span>}
              </span>
            ) : null}

            {track.key && (
              <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-mono font-semibold text-white">
                {track.key}
              </span>
            )}

            {track.genres.map(genre => (
              <span
                key={genre}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px]",
                  genre === item.matchedGenre
                    ? "border-white/35 bg-white/15 text-white"
                    : "border-white/10 bg-white/5 text-zinc-300"
                )}
              >
                {genre}
              </span>
            ))}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
