"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Heart, Loader2, Pause, Play, RotateCcw, X, AlertCircle } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { usePlayer } from "@/components/providers/player-provider";
import { ApiError, DigCardResponse, PlaylistResponse, digApi, playlistsApi } from "@/lib/api";
import { mapTrackResponse } from "@/lib/data";
import { cn } from "@/lib/utils";
import { SwipeCard } from "@/components/dig/swipe-card";
import type { Playback } from "@/components/dig/scrub-bar";
import { VolumeControl } from "@/components/layout/volume-control";
import { DigItem, SNIPPET_SECONDS, SwipeDirection } from "@/components/dig/dig-types";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

/** Cards kept prefetched (the top one plus the two visible behind it). */
const QUEUE_SIZE = 3;
const TOAST_MS = 3500;
/** J / L jump distance. */
const JUMP_SECONDS = 15;

type Toast = { id: number; text: string };
type HistoryEntry = { dir: SwipeDirection; item: DigItem };

function toItem(card: DigCardResponse): DigItem {
  return {
    track: mapTrackResponse(card.track),
    tier: card.tier,
    matchedGenre: card.matchedGenre,
    viaGenre: card.viaGenre,
    // Somewhere in the body of the track, past most intros and before most outros.
    startRatio: 0.3 + Math.random() * 0.3,
  };
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

interface SwipeDeckProps {
  playlist: PlaylistResponse;
  /** False when the page was opened straight from a URL: browsers block autoplay without a click. */
  autoStart: boolean;
  onCountChange: (delta: number) => void;
  onChangePlaylist: () => void;
}

export function SwipeDeck({ playlist, autoStart, onCountChange, onChangePlaylist }: SwipeDeckProps) {
  const { token } = useAuth();
  const { playSnippet, isPlaying, setIsPlaying, audioRef, toggleMute } = usePlayer();
  const playlistId = playlist.id;

  const [queue, setQueueState] = useState<DigItem[]>([]);
  const queueRef = useRef<DigItem[]>([]);
  const setQueue = useCallback((next: DigItem[]) => {
    queueRef.current = next;
    setQueueState(next);
  }, []);

  const [exhausted, setExhausted] = useState(false);
  const exhaustedRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [started, setStarted] = useState(autoStart);
  const [exitDir, setExitDir] = useState<SwipeDirection | null>(null);
  // The card an undo just brought back: it flies in from the side it left.
  const [returning, setReturning] = useState<{ id: number; dir: SwipeDirection } | null>(null);
  const [history, setHistory] = useState<HistoryEntry | null>(null);
  const [stats, setStats] = useState({ added: 0, skipped: 0 });
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Top card's audio position (seconds) and real length once loaded.
  const [position, setPosition] = useState({ current: 0, duration: 0 });
  // Once the user scrubs or jumps, the top card stops looping its snippet and plays on.
  const [free, setFree] = useState(false);
  const freeRef = useRef(false);
  const [restarting, setRestarting] = useState(false);

  // Track ids whose add/decline is still in flight: excluded from /next so they can't come back
  // before the server has recorded them.
  const pendingIdsRef = useRef<Set<number>>(new Set());
  const playlistGenresRef = useRef<Set<string>>(new Set());
  const fillingRef = useRef(false);
  // Bumped on restart/playlist change so a stale in-flight fill can't append to the new deck.
  const generationRef = useRef(0);

  const pushToast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts(prev => [...prev.slice(-2), { id, text }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), TOAST_MS);
  }, []);

  const fill = useCallback(async () => {
    if (!token || fillingRef.current) return;
    fillingRef.current = true;
    const generation = generationRef.current;
    try {
      while (queueRef.current.length < QUEUE_SIZE && !exhaustedRef.current) {
        const exclude = [...queueRef.current.map(i => i.track.id), ...pendingIdsRef.current];
        const card = await digApi.next(playlistId, exclude, token);
        if (generation !== generationRef.current) return;
        if (!card) {
          exhaustedRef.current = true;
          setExhausted(true);
          break;
        }
        setQueue([...queueRef.current, toItem(card)]);
      }
      setLoadError(null);
    } catch (err) {
      if (generation === generationRef.current) {
        setLoadError(errorText(err, "Couldn't load the next track."));
      }
    } finally {
      fillingRef.current = false;
      if (generation === generationRef.current) setLoading(false);
    }
  }, [playlistId, token, setQueue]);

  // Load the deck. The parent keys this component by playlist id, so switching playlists remounts
  // it with fresh state instead of resetting here.
  useEffect(() => {
    if (!token) return;
    // Genres first, so the first add's new-genre diff (playlistGenresRef) is correct.
    digApi.genres(playlistId, token)
      .then(names => { playlistGenresRef.current = new Set(names.map(n => n.toLowerCase())); })
      .catch(() => {})
      .finally(() => fill());
  }, [playlistId, token, fill]);

  // Stop the snippet when leaving the page: playback belongs to the deck here.
  useEffect(() => () => setIsPlaying(false), [setIsPlaying]);

  // Play the top card's snippet whenever it changes.
  const top = queue[0] ?? null;
  const topId = top?.track.id ?? null;
  const [positionFor, setPositionFor] = useState<number | null>(null);
  if (positionFor !== topId) {
    setPositionFor(topId);
    setPosition({ current: 0, duration: 0 });
    setFree(false);
  }
  useEffect(() => { freeRef.current = free; }, [free]);
  useEffect(() => {
    if (!started || !top) return;
    playSnippet(top.track, top.startRatio);
    // Keyed on the id only: re-renders of the same card must not restart its snippet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topId, started]);

  // Loop the snippet (until the user takes over) and track the position for the scrub bar.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !top || !started) return;
    const startTime = () => (Number.isFinite(audio.duration) ? audio.duration * top.startRatio : 0);
    const onTime = () => {
      if (!freeRef.current) {
        const elapsed = audio.currentTime - startTime();
        if (elapsed >= SNIPPET_SECONDS || elapsed < -1) {
          audio.currentTime = startTime();
        }
      }
      setPosition({
        current: audio.currentTime,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      });
    };
    // Reaching the end (a short track inside snippet mode, or listening freely to the outro):
    // go back to the snippet and loop it again. The provider's onEnded flips isPlaying off
    // first, so resume after it.
    const onEnded = () => {
      audio.currentTime = startTime();
      freeRef.current = false;
      setFree(false);
      setTimeout(() => setIsPlaying(true), 0);
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", onEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topId, started, audioRef, setIsPlaying]);

  const decide = useCallback((dir: SwipeDirection) => {
    const item = queueRef.current[0];
    if (!item || !token) return;
    const trackId = item.track.id;

    setExitDir(dir);
    setQueue(queueRef.current.slice(1));
    setHistory({ dir, item });
    setStats(s => dir === "add" ? { ...s, added: s.added + 1 } : { ...s, skipped: s.skipped + 1 });
    pendingIdsRef.current.add(trackId);

    let newGenres: string[] = [];
    if (dir === "add") {
      onCountChange(1);
      newGenres = item.track.genres.filter(g => !playlistGenresRef.current.has(g.toLowerCase()));
      newGenres.forEach(g => playlistGenresRef.current.add(g.toLowerCase()));
    }

    const write = dir === "add"
      ? playlistsApi.addTrack(playlistId, trackId, token)
      : digApi.decline(playlistId, trackId, token);

    write
      .catch(err => {
        // Roll back: put the card back on top.
        if (dir === "add") {
          onCountChange(-1);
          newGenres.forEach(g => playlistGenresRef.current.delete(g.toLowerCase()));
        }
        setStats(s => dir === "add" ? { ...s, added: s.added - 1 } : { ...s, skipped: s.skipped - 1 });
        setHistory(null);
        setExitDir(null);
        setQueue([item, ...queueRef.current.filter(i => i.track.id !== trackId)]);
        pushToast(errorText(err, dir === "add" ? "Couldn't add the track." : "Couldn't skip the track."));
      })
      .finally(() => {
        pendingIdsRef.current.delete(trackId);
        // A newly added genre can make an already-queued (but not yet shown) card a DIRECT match
        // without a round-trip: the frontend already has that card's track genres and the
        // playlist's up-to-date genre set, so upgrade it in place instead of leaving its
        // SIBLING/BPM_MATCH/WILDCARD tier stale until it's re-fetched (which may never happen,
        // since fill() only tops the queue up and never discards still-valid cards).
        if (newGenres.length > 0) {
          const genreSet = playlistGenresRef.current;
          setQueue(queueRef.current.map(i => {
            if (i.tier === "DIRECT") return i;
            const matched = i.track.genres
              .filter(g => genreSet.has(g.toLowerCase()))
              .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))[0];
            return matched ? { ...i, tier: "DIRECT", matchedGenre: matched, viaGenre: null } : i;
          }));
        }
        fill();
      });
  }, [token, playlistId, setQueue, onCountChange, pushToast, fill]);

  const undo = useCallback(async () => {
    if (!history || !token) return;
    const { dir, item } = history;
    setHistory(null);
    try {
      if (dir === "add") {
        await playlistsApi.removeTrack(playlistId, item.track.id, token);
        onCountChange(-1);
        // Re-sync genres from the server: the removed track may have been the only one with some.
        digApi.genres(playlistId, token)
          .then(names => { playlistGenresRef.current = new Set(names.map(n => n.toLowerCase())); })
          .catch(() => {});
      } else {
        await digApi.undoDecline(playlistId, item.track.id, token);
      }
      setStats(s => dir === "add" ? { ...s, added: s.added - 1 } : { ...s, skipped: s.skipped - 1 });
      setReturning({ id: item.track.id, dir });
      exhaustedRef.current = false;
      setExhausted(false);
      setQueue([item, ...queueRef.current.filter(i => i.track.id !== item.track.id)]);
    } catch (err) {
      setHistory(history);
      pushToast(errorText(err, "Couldn't undo."));
    }
  }, [history, token, playlistId, onCountChange, setQueue, pushToast]);

  const restart = useCallback(async () => {
    if (!token) return;
    setRestarting(true);
    try {
      await digApi.restart(playlistId, token);
      generationRef.current++;
      exhaustedRef.current = false;
      fillingRef.current = false;
      setExhausted(false);
      setHistory(null);
      setStats({ added: 0, skipped: 0 });
      setLoading(true);
      setQueue([]);
      await fill();
    } catch (err) {
      pushToast(errorText(err, "Couldn't restart the deck."));
    } finally {
      setRestarting(false);
    }
  }, [token, playlistId, fill, setQueue, pushToast]);

  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !started || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(Math.max(0, seconds), Math.max(0, audio.duration - 0.25));
    freeRef.current = true;
    setFree(true);
    setPosition({ current: audio.currentTime, duration: audio.duration });
  }, [audioRef, started]);

  const jump = useCallback((delta: number) => {
    const audio = audioRef.current;
    if (audio) seekTo(audio.currentTime + delta);
  }, [audioRef, seekTo]);

  const togglePlay = useCallback(() => {
    if (!started) {
      setStarted(true);
      return;
    }
    setIsPlaying(p => !p);
  }, [started, setIsPlaying]);

  // Keyboard: ← skip, → add, Z / Backspace undo. Space stays the global play/pause.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.closest("input, textarea, select, [data-slot='dialog-content']"))) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); if (started) decide("skip"); }
      else if (e.key === "ArrowRight") { e.preventDefault(); if (started) decide("add"); }
      else if (e.key === "z" || e.key === "Z" || e.key === "Backspace") { e.preventDefault(); undo(); }
      else if (e.key === "m" || e.key === "M") { e.preventDefault(); toggleMute(); }
      else if (e.key === "j" || e.key === "J") { e.preventDefault(); jump(-JUMP_SECONDS); }
      else if (e.key === "l" || e.key === "L") { e.preventDefault(); jump(JUMP_SECONDS); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [decide, undo, started, toggleMute, jump]);

  const showEmpty = exhausted && queue.length === 0;

  // Until the audio reports its real length, fall back to the length the backend knows.
  const topPlayback: Playback | null = top ? (() => {
    const duration = position.duration || top.track.durationSeconds;
    const snippetStart = duration * top.startRatio;
    return {
      current: position.current,
      duration,
      snippetStart,
      snippetEnd: Math.min(duration, snippetStart + SNIPPET_SECONDS),
      free,
    };
  })() : null;

  return (
    <div className="relative flex flex-1 flex-col items-center justify-center gap-6 px-4 pb-6 pt-2 min-h-0">
      {/* Toasts */}
      <div className="pointer-events-none absolute top-2 left-1/2 z-40 flex w-full max-w-sm -translate-x-1/2 flex-col items-center gap-2 px-4">
        <AnimatePresence>
          {toasts.map(t => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: -16, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.95 }}
              className="flex items-center gap-2 rounded-full border border-red-900 bg-red-950/80 px-4 py-2 text-sm font-medium text-red-200 shadow-2xl backdrop-blur-xl"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">{t.text}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Deck */}
      <div className="relative w-[min(88vw,380px)] h-[min(58dvh,540px)] min-h-[340px]">
        {showEmpty ? null : loading && queue.length === 0 ? (
          <div className="absolute inset-0 rounded-3xl border border-white/10 bg-zinc-900/40 animate-pulse flex items-center justify-center">
            <Loader2 className="w-8 h-8 text-zinc-500 animate-spin" />
          </div>
        ) : loadError && queue.length === 0 ? (
          <div className="absolute inset-0 rounded-3xl border border-red-950 bg-red-950/20 flex flex-col items-center justify-center gap-3 p-8 text-center">
            <AlertCircle className="w-8 h-8 text-red-400" />
            <p className="text-sm text-red-300">{loadError}</p>
            <button onClick={() => { setLoading(true); fill(); }} className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-black">Try again</button>
          </div>
        ) : (
          <AnimatePresence custom={exitDir} initial={false}>
            {queue.slice(0, QUEUE_SIZE).map((item, index) => (
              <SwipeCard
                key={item.track.id}
                item={item}
                stackIndex={index}
                enterFrom={returning?.id === item.track.id ? returning.dir : null}
                isPlaying={started && isPlaying && index === 0}
                playback={index === 0 ? topPlayback : null}
                onSeek={seekTo}
                onDecide={decide}
                onTogglePlay={togglePlay}
              />
            )).reverse()}
          </AnimatePresence>
        )}

        {/* Click-to-start gate (autoplay needs a user gesture) */}
        <AnimatePresence>
          {!started && queue.length > 0 && (
            <motion.button
              key="start"
              onClick={() => setStarted(true)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, scale: 1.05 }}
              className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-3xl bg-black/60 backdrop-blur-sm text-white"
            >
              <motion.span
                animate={{ scale: [1, 1.08, 1] }}
                transition={{ duration: 1.6, repeat: Infinity }}
                className="flex h-20 w-20 items-center justify-center rounded-full bg-white text-black shadow-[0_0_60px_rgba(255,255,255,0.35)]"
              >
                <Play className="w-9 h-9 ml-1" />
              </motion.span>
              <span className="text-lg font-bold">Start digging</span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* End of deck */}
      <Dialog open={showEmpty} onOpenChange={() => {}}>
        <DialogContent showCloseButton={false} className="bg-zinc-950 border-zinc-900 text-white sm:max-w-md rounded-xl p-6">
          <DialogHeader className="mb-4">
            <DialogTitle className="text-xl font-semibold">You&apos;ve dug through the whole crate</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-zinc-300">
            Every track has either landed in <span className="font-medium text-white">{playlist.name}</span> or been skipped.
            {(stats.added > 0 || stats.skipped > 0) && <> This session: {stats.added} added, {stats.skipped} skipped.</>}
          </p>
          <p className="text-sm text-zinc-400 mt-2">Restart brings back the tracks you skipped for this playlist.</p>
          <DialogFooter className="mt-6 gap-2">
            <Button
              onClick={onChangePlaylist}
              variant="ghost"
              className="text-zinc-400 hover:text-white hover:bg-zinc-900"
            >
              Other playlist
            </Button>
            <Button
              onClick={restart}
              disabled={restarting}
              className="bg-white hover:bg-zinc-200 text-black font-medium"
            >
              {restarting ? <Loader2 className="w-5 h-5 animate-spin" /> : "Restart"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Controls */}
      {!showEmpty && (
        // Play sits in the middle column, under the card's centre line; equal side columns keep it
        // there even though Undo + Skip (left) are wider than Add (right).
        <div className="grid w-full max-w-[380px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 sm:gap-5">
          <div className="flex items-center justify-end gap-3 sm:gap-5">
            <ControlButton label="Undo (Z)" onClick={undo} disabled={!history} size="sm" className="text-amber-300 border-amber-400/30 hover:bg-amber-400/10">
              <RotateCcw className="w-5 h-5" />
            </ControlButton>
            <ControlButton label="Skip (←)" onClick={() => decide("skip")} disabled={!top || !started} size="lg" className="text-rose-400 border-rose-500/40 hover:bg-rose-500/10 hover:shadow-[0_0_40px_rgba(244,63,94,0.35)]">
              <X className="w-8 h-8" strokeWidth={3} />
            </ControlButton>
          </div>
          <ControlButton label={isPlaying ? "Pause (Space)" : "Play (Space)"} onClick={togglePlay} disabled={!top} size="sm" className="text-white border-white/20 hover:bg-white/10">
            {started && isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </ControlButton>
          <div className="flex items-center justify-start">
            <ControlButton label="Add (→)" onClick={() => decide("add")} disabled={!top || !started} size="lg" className="text-emerald-400 border-emerald-500/40 hover:bg-emerald-500/10 hover:shadow-[0_0_40px_rgba(16,185,129,0.35)]">
              <Heart className="w-8 h-8" fill="currentColor" />
            </ControlButton>
          </div>
        </div>
      )}

      {!showEmpty && (
        <VolumeControl
          className="w-48 rounded-full border border-white/10 bg-zinc-950/60 backdrop-blur-xl px-4 py-2"
          iconClassName="text-zinc-400 group-hover:text-white"
        />
      )}

      {!showEmpty && (
        <p className="hidden md:block text-xs text-zinc-600">
          ← skip · → add · Z undo · J/L ±15s · drag the top bar to scrub · Space play/pause · M mute
        </p>
      )}
    </div>
  );
}

function ControlButton({ children, label, onClick, disabled, size, className }: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  size: "sm" | "lg";
  className?: string;
}) {
  return (
    <motion.button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      whileHover={disabled ? undefined : { scale: 1.08 }}
      whileTap={disabled ? undefined : { scale: 0.85 }}
      className={cn(
        "flex items-center justify-center rounded-full border bg-zinc-950/70 backdrop-blur-xl transition-[background-color,box-shadow] disabled:opacity-30 disabled:cursor-not-allowed",
        size === "lg" ? "h-16 w-16 sm:h-[72px] sm:w-[72px]" : "h-12 w-12",
        className
      )}
    >
      {children}
    </motion.button>
  );
}
