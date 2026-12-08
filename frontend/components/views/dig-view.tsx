"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { useAuth } from "@/components/providers/auth-provider";
import { usePlaylists } from "@/components/providers/playlist-provider";
import { ApiError, PlaylistResponse, playlistsApi } from "@/lib/api";
import { DigTopBar } from "@/components/dig/dig-top-bar";
import { PlaylistPicker } from "@/components/dig/playlist-picker";
import { SwipeDeck } from "@/components/dig/swipe-deck";

/**
 * Crate Digger: a standalone page (no library sidebar/bottom player) where an editor picks a
 * playlist and swipes through recommended track snippets. The chosen playlist lives in
 * `?playlist=<id>` so the deck survives a refresh.
 *
 * Intentionally leaves its root background transparent so the parent page's `ambient-surface-page`
 * (and Ambient Mode's WebGL shader behind it) shines straight through.
 */
export function DigView() {
  const { token, user } = useAuth();
  const { refreshPlaylists } = usePlaylists();
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedId = Number(searchParams.get("playlist")) || null;

  const [playlists, setPlaylists] = useState<PlaylistResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trackCount, setTrackCount] = useState(0);
  const [addPulse, setAddPulse] = useState(0);
  // A playlist picked by click in this visit can autoplay; one restored from the URL can't.
  const [pickedByClick, setPickedByClick] = useState(false);

  const canDig = user?.role === "EDITOR" || user?.role === "ADMIN";

  const loadPlaylists = useCallback(async () => {
    if (!token) return;
    try {
      setPlaylists(await playlistsApi.list(token, true));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load playlists.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    playlistsApi.list(token, true)
      .then(list => { if (active) { setPlaylists(list); setError(null); } })
      .catch(err => { if (active) setError(err instanceof ApiError ? err.message : "Could not load playlists."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  // The sidebar's playlist counts are stale after a dig session.
  useEffect(() => () => { refreshPlaylists(); }, [refreshPlaylists]);

  const selected = playlists.find(p => p.id === selectedId) ?? null;

  // Seed the live count when the selection changes (not on every list refresh, which would
  // clobber adds made during the session).
  const selectedKey = selected?.id ?? null;
  const [countFor, setCountFor] = useState<number | null>(null);
  if (countFor !== selectedKey) {
    setCountFor(selectedKey);
    if (selected) setTrackCount(selected.trackCount);
  }

  const pick = (playlist: PlaylistResponse) => {
    setPlaylists(prev => prev.some(p => p.id === playlist.id) ? prev : [playlist, ...prev]);
    setPickedByClick(true);
    setAddPulse(0);
    router.replace(`/dig?playlist=${playlist.id}`);
  };

  const backToPicker = () => {
    loadPlaylists();
    router.replace("/dig");
  };

  const onCountChange = useCallback((delta: number) => {
    setTrackCount(c => Math.max(0, c + delta));
    if (delta > 0) setAddPulse(p => p + 1);
  }, []);

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <DigTopBar
        playlist={selected}
        trackCount={trackCount}
        addPulse={addPulse}
        onChangePlaylist={backToPicker}
      />

      {!canDig ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center text-zinc-400">
          Crate Digger needs an editor account, because it adds tracks to playlists.
        </div>
      ) : (
        <AnimatePresence mode="wait">
          {selected ? (
            <motion.div
              key={`deck-${selected.id}`}
              className="relative flex flex-1 flex-col min-h-0"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ duration: 0.22 }}
            >
              <SwipeDeck
                key={selected.id}
                playlist={selected}
                autoStart={pickedByClick}
                onCountChange={onCountChange}
                onChangePlaylist={backToPicker}
              />
            </motion.div>
          ) : (
            <motion.div
              key="picker"
              className="relative flex flex-1 flex-col min-h-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.22 }}
            >
              <PlaylistPicker
                playlists={playlists}
                loading={loading && playlists.length === 0}
                error={error ?? (selectedId && !loading && !selected ? "That playlist doesn't exist or you can't add tracks to it." : null)}
                onPick={pick}
              />
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}
