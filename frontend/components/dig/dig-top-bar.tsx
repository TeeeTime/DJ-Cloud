"use client";

import React from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { Layers, ListMusic } from "lucide-react";
import { BrandLogo } from "@/components/layout/brand-logo";
import { Button } from "@/components/ui/button";
import type { PlaylistResponse } from "@/lib/api";

interface DigTopBarProps {
  playlist: PlaylistResponse | null;
  trackCount: number;
  /** Bumped on every add, to replay the "+1" pop. */
  addPulse: number;
  onChangePlaylist: () => void;
}

export function DigTopBar({ playlist, trackCount, addPulse, onChangePlaylist }: DigTopBarProps) {
  return (
    <header className="relative z-20 h-16 md:h-20 shrink-0 grid grid-cols-[auto_1fr_auto] sm:grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 md:px-8 border-b border-zinc-900/80 bg-black/40 backdrop-blur-xl ambient-surface-header">
      {/* sm+: equal 1fr side columns keep the playlist link on the true page centre, whatever the
          logo and the Switch button measure. Below sm there isn't room for that, so the middle
          column just takes the leftover space. */}
      <div className="flex justify-start min-w-0">
        <BrandLogo />
      </div>

      <div className="flex justify-center min-w-0">
        {playlist && (
          <motion.div
            key={addPulse}
            initial={addPulse > 0 ? { scale: 1.12 } : false}
            animate={{ scale: 1 }}
            transition={{ type: "spring", stiffness: 400, damping: 14 }}
            className="relative min-w-0 max-w-full sm:max-w-[min(28rem,40vw)]"
          >
            <Link
              href={`/playlist/${playlist.id}`}
              // Sidebar playlist-entry shape (sidebar.tsx), with a translucent fill so it sits quietly in the bar.
              className="flex items-center gap-3 min-w-0 max-w-full px-3 py-2 text-sm font-medium rounded-md border border-white/10 bg-zinc-900/60 backdrop-blur-md text-white hover:bg-zinc-800/70 transition-colors"
              title={`Open ${playlist.name}`}
            >
              <ListMusic className="w-4 h-4 shrink-0" />
              <span className="truncate">{playlist.name}</span>
              <span className="shrink-0 text-xs text-zinc-500 tabular-nums">{trackCount}</span>
            </Link>
            <AnimatePresence>
              {addPulse > 0 && (
                <motion.span
                  key={addPulse}
                  initial={{ opacity: 1, y: 0 }}
                  animate={{ opacity: 0, y: -26 }}
                  transition={{ duration: 0.9, ease: "easeOut" }}
                  className="pointer-events-none absolute -right-1 top-0 text-xs font-black text-emerald-400"
                >
                  +1
                </motion.span>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </div>

      <div className="flex justify-end">
        {playlist && (
          <Button
            onClick={onChangePlaylist}
            aria-label="Switch playlist"
            className="bg-white hover:bg-zinc-200 text-black gap-2 h-10 px-3 md:px-5 rounded-md font-medium transition-colors"
          >
            <Layers className="w-4 h-4" />
            <span className="hidden sm:inline">Switch playlist</span>
          </Button>
        )}
      </div>
    </header>
  );
}
