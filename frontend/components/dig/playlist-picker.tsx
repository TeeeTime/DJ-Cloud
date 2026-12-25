"use client";

import React from "react";
import { motion } from "motion/react";
import { AlertCircle, Loader2, Plus, UserRound, UsersRound } from "lucide-react";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { AuroraText } from "@/components/ui/aurora-text";
import { CreatePlaylistDialog } from "@/components/views/create-playlist-dialog";
import type { PlaylistResponse } from "@/lib/api";

interface PlaylistPickerProps {
  playlists: PlaylistResponse[];
  loading: boolean;
  error: string | null;
  onPick: (playlist: PlaylistResponse) => void;
}

const cardMotion = {
  hidden: { opacity: 0, y: 24, scale: 0.96 },
  show: (i: number) => ({ opacity: 1, y: 0, scale: 1, transition: { delay: 0.05 * i, type: "spring" as const, stiffness: 260, damping: 24 } }),
};

export function PlaylistPicker({ playlists, loading, error, onPick }: PlaylistPickerProps) {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl px-4 py-10 md:px-8 md:py-16">
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="mb-10 md:mb-14 text-center">
          <p className="mb-3 text-xs font-semibold uppercase tracking-[0.3em] text-zinc-500">Crate Digger</p>
          <h1 className="text-4xl md:text-6xl font-black tracking-tighter text-white">
            Pick a <AuroraText colors={["#3d0000", "#7a0010", "#c2001f", "#ff2030", "#ffffff", "#ff2030", "#c2001f", "#7a0010"]}>crate</AuroraText> to fill
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-sm md:text-base text-zinc-400">
            Swipe through snippets picked from your playlist&apos;s genres and their neighbours.
            Right to add, left to skip. Every new genre you add opens up more of the library.
          </p>
        </motion.div>

        {error && (
          <div className="mb-6 flex items-center gap-2 text-sm text-red-400 border border-red-950 bg-red-950/20 rounded-lg px-4 py-3">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          <motion.div variants={cardMotion} initial="hidden" animate="show" custom={0}>
            <CreatePlaylistDialog
              onCreated={onPick}
              trigger={
                <button className="group h-full min-h-40 w-full rounded-xl border border-dashed border-zinc-700 hover:border-zinc-500 bg-transparent hover:bg-zinc-900/40 flex flex-col items-center justify-center gap-2 p-6 text-sm text-zinc-400 hover:text-white transition-colors cursor-pointer">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-900 group-hover:bg-zinc-800 group-hover:rotate-90 transition-all duration-300">
                    <Plus className="w-5 h-5" />
                  </span>
                  <span className="font-medium">New playlist</span>
                  <span className="text-xs text-zinc-600">Starts with wildcards until the first add</span>
                </button>
              }
            />
          </motion.div>

          {/* Same card as the All Playlists view (playlist-browser-view.tsx), but picking instead of linking. */}
          {playlists.map((pl, i) => (
            <motion.button
              key={pl.id}
              type="button"
              variants={cardMotion}
              initial="hidden"
              animate="show"
              custom={i + 1}
              whileTap={{ scale: 0.98 }}
              onClick={() => onPick(pl)}
              className="block group text-left"
            >
              <Card className="h-full hover:ring-foreground/20 hover:bg-zinc-900/40 transition-colors cursor-pointer">
                <CardHeader>
                  <CardTitle className="min-w-0">
                    <span className="truncate block" title={pl.name}>{pl.name}</span>
                  </CardTitle>
                  <div className="flex items-center gap-1.5 text-xs text-zinc-500 min-w-0">
                    {pl.isPublic ? <UsersRound className="w-3 h-3 shrink-0" /> : <UserRound className="w-3 h-3 shrink-0" />}
                    <span className="truncate" title={pl.ownerUsername}>by {pl.ownerUsername}</span>
                  </div>
                </CardHeader>
                <CardContent>
                  {pl.topGenres.length > 0 ? (
                    // Same look as GenreLinks' "badge" variant, minus the navigation: a click here
                    // should pick the playlist, not leave the page.
                    <div className="flex flex-wrap gap-1.5">
                      {pl.topGenres.map(g => (
                        <span key={g} className="text-xs text-zinc-300 border border-zinc-700 bg-zinc-800 px-2 py-0.5 rounded-full">{g}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-xs text-zinc-600">No genres tagged</span>
                  )}
                </CardContent>
                <CardFooter className="text-xs text-zinc-500">
                  {pl.trackCount} {pl.trackCount === 1 ? "track" : "tracks"}
                </CardFooter>
              </Card>
            </motion.button>
          ))}
        </div>

        {loading && (
          <div className="mt-8 flex items-center justify-center gap-2 text-sm text-zinc-500">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading playlists…
          </div>
        )}
      </div>
    </div>
  );
}
