"use client";

import React from "react";
import { animate, motion, PanInfo, useMotionValue, useTransform } from "motion/react";
import { Disc3, Gauge, Music2, Shuffle, Sparkles, Target } from "lucide-react";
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
    rotate: dir === "add" ? 24 : dir === "skip" ? -24 : 0,
    opacity: 0,
    scale: dir ? 1 : 0.9,
  }),
  exit: (dir: SwipeDirection | null) => ({
    x: dir === "add" ? 620 : -620,
    y: 40,
    rotate: dir === "add" ? 28 : -28,
    opacity: 0,
    transition: { duration: 0.38, ease: [0.32, 0.72, 0, 1] as const },
  }),
};

const TIER_STYLE = {
  DIRECT: { icon: Target, className: "bg-blue-500/15 text-blue-200 border-blue-400/30" },
  SIBLING: { icon: Sparkles, className: "bg-fuchsia-500/15 text-fuchsia-200 border-fuchsia-400/30" },
  BPM_MATCH: { icon: Gauge, className: "bg-amber-500/15 text-amber-200 border-amber-400/30" },
  WILDCARD: { icon: Shuffle, className: "bg-lime-500/15 text-lime-200 border-lime-400/30" },
} as const;

function tierLabel(item: DigItem): string {
  if (item.tier === "DIRECT") return item.matchedGenre ? `${item.matchedGenre} match` : "Genre match";
  if (item.tier === "SIBLING") return item.viaGenre ? `Related to ${item.viaGenre}` : "Related genre";
  if (item.tier === "BPM_MATCH") return item.track.bpm ? `${item.track.bpm} BPM match` : "BPM Match";
  return "Wildcard";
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
  const rotate = useTransform(x, [-260, 260], [-18, 18]);
  const addOpacity = useTransform(x, [20, SWIPE_DISTANCE], [0, 1]);
  const skipOpacity = useTransform(x, [-SWIPE_DISTANCE, -20], [1, 0]);
  const glow = useTransform(
    x,
    [-160, 0, 160],
    ["0 0 70px 4px rgba(244,63,94,0.55)", "0 25px 60px -15px rgba(0,0,0,0.9)", "0 0 70px 4px rgba(16,185,129,0.55)"]
  );

  const draggedRef = React.useRef(false);

  const handleDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.x > SWIPE_DISTANCE || info.velocity.x > SWIPE_VELOCITY) {
      onDecide("add");
    } else if (info.offset.x < -SWIPE_DISTANCE || info.velocity.x < -SWIPE_VELOCITY) {
      onDecide("skip");
    } else {
      animate(x, 0, { type: "spring", stiffness: 500, damping: 32 });
    }
  };

  const TierIcon = TIER_STYLE[item.tier].icon;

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
        style={{ boxShadow: isTop ? glow : undefined }}
      >
        {/* Artwork: same flat zinc placeholder as the library/bottom player for tracks without
            cover art (not ambient mode's generated art — this deck's cards are plain library
            browsing, not the ambient visual). */}
        <div className="absolute inset-0 bg-zinc-900 flex items-center justify-center">
          {isTop && isPlaying ? (
            <Disc3 className="w-32 h-32 text-zinc-600 animate-[spin_6s_linear_infinite]" />
          ) : (
            <Music2 className="w-24 h-24 text-zinc-700" />
          )}
        </div>
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        )}

        {/* Whole-track scrub bar with the snippet window highlighted */}
        {isTop && playback && <ScrubBar playback={playback} onSeek={onSeek} />}

        {/* Tier badge + spinning disc */}
        <div className="absolute top-7 left-4 right-4 flex items-start justify-between gap-2">
          <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold backdrop-blur-md", TIER_STYLE[item.tier].className)}>
            <TierIcon className="w-3 h-3" />
            <span className="truncate max-w-[14rem]">{tierLabel(item)}</span>
          </span>
          {isTop && (
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/40 backdrop-blur-md border border-white/10">
              <Disc3 className={cn("w-4 h-4 text-white", isPlaying && "animate-[spin_2s_linear_infinite]")} />
            </span>
          )}
        </div>

        {/* Swipe stamps */}
        {isTop && (
          <>
            <motion.div style={{ opacity: addOpacity }} className="absolute top-20 left-6 -rotate-12 rounded-xl border-4 border-emerald-400 px-4 py-1 text-3xl font-black tracking-widest text-emerald-400 bg-black/20 backdrop-blur-sm">
              ADD
            </motion.div>
            <motion.div style={{ opacity: skipOpacity }} className="absolute top-20 right-6 rotate-12 rounded-xl border-4 border-rose-500 px-4 py-1 text-3xl font-black tracking-widest text-rose-500 bg-black/20 backdrop-blur-sm">
              SKIP
            </motion.div>
          </>
        )}

        {/* Info */}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent px-5 pb-5 pt-24">
          <h2 className="text-2xl font-black tracking-tight text-white leading-tight line-clamp-2" title={track.title}>{track.title}</h2>
          <p className="mt-1 text-sm text-zinc-300 truncate">{track.artist || "Unknown artist"}</p>
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {track.bpm ? (
              <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-mono font-semibold text-white">{track.bpm} BPM</span>
            ) : null}
            {track.key && (
              <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-mono font-semibold text-white">{track.key}</span>
            )}
            {track.genres.map(genre => (
              <span
                key={genre}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px]",
                  genre === item.matchedGenre ? "border-white/40 bg-white/20 text-white" : "border-white/10 bg-white/5 text-zinc-300"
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
