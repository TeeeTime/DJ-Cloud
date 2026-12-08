"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  FastForward,
  Heart,
  Layers,
  Loader2,
  PartyPopper,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { usePlayer } from "@/components/providers/player-provider";
import { ApiError, DigCardResponse, PlaylistResponse, digApi, playlistsApi } from "@/lib/api";
import { mapTrackResponse } from "@/lib/data";
import { cn } from "@/lib/utils";
import { SwipeCard } from "@/components/dig/swipe-card";
import type { Playback } from "@/components/dig/scrub-bar";
import { VolumeControl } from "@/components/layout/volume-control";
import { DigItem, SNIPPET_SECONDS, SwipeDirection } from "@/components/dig/dig-types";

/** Cards kept prefetched (the top one plus the two visible behind it). */
const QUEUE_SIZE = 3;
const MAX_UNDO_HISTORY = 12;
const TOAST_MS = 3500;
/** J / L jump distance & right-side quick jump button. */
const JUMP_SECONDS = 15;
/** Smooth fade-in duration (ms) when starting or looping a snippet to eliminate audio clicks. */
const FADE_IN_MS = 160;

type Toast = { id: number; kind: "unlock" | "error"; text: string };
type HistoryEntry = { dir: SwipeDirection; item: DigItem };

function toItem(card: DigCardResponse): DigItem {
  const hasDrop = card.dropStartRatio !== null && card.dropStartRatio !== undefined;
  return {
    track: mapTrackResponse(card.track),
    tier: card.tier,
    matchedGenre: card.matchedGenre,
    viaGenre: card.viaGenre,
    waveformPeaks: card.waveformPeaks ?? null,
    hasDropDetection: hasDrop,
    startRatio: hasDrop ? card.dropStartRatio! : 0.3 + Math.random() * 0.3,
    playlistAvgBpm: card.playlistAvgBpm ?? null,
    harmonicMatch: Boolean(card.harmonicMatch),
    matchedKey: card.matchedKey ?? null,
    remainingCount: card.remainingCount ?? 0,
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
  const { playSnippet, isPlaying, setIsPlaying, audioRef, volume, toggleMute } = usePlayer();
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
  const [returning, setReturning] = useState<{ id: number; dir: SwipeDirection } | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [stats, setStats] = useState({ added: 0, skipped: 0 });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [position, setPosition] = useState({ current: 0, duration: 0 });
  const [free, setFree] = useState(false);
  const freeRef = useRef(false);
  const [restarting, setRestarting] = useState(false);

  const pendingIdsRef = useRef<Set<number>>(new Set());
  const playlistGenresRef = useRef<Set<string>>(new Set());
  const fillingRef = useRef(false);
  const generationRef = useRef(0);
  const fadeRafRef = useRef<number | null>(null);
  const volumeRef = useRef(volume);
  useEffect(() => { volumeRef.current = volume; }, [volume]);

  // Smooth volume ramp-in to eliminate hard audio clicks on snippet start & loop reset.
  const triggerFadeIn = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (fadeRafRef.current !== null) cancelAnimationFrame(fadeRafRef.current);
    const target = Math.max(0, Math.min(1, volumeRef.current / 100));
    if (target <= 0) {
      audio.volume = 0;
      return;
    }
    let start: number | null = null;
    audio.volume = 0;
    const step = (now: number) => {
      if (start === null) start = now;
      const t = Math.max(0, Math.min(1, (now - start) / FADE_IN_MS));
      const eased = 1 - Math.pow(1 - t, 2);
      const currentTarget = Math.max(0, Math.min(1, volumeRef.current / 100));
      audio.volume = Math.max(0, Math.min(1, currentTarget * eased));
      if (t < 1) {
        fadeRafRef.current = requestAnimationFrame(step);
      } else {
        fadeRafRef.current = null;
      }
    };
    fadeRafRef.current = requestAnimationFrame(step);
  }, [audioRef]);

  useEffect(() => () => {
    if (fadeRafRef.current !== null) cancelAnimationFrame(fadeRafRef.current);
    if (audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current / 100));
  }, [audioRef]);

  const pushToast = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts(prev => [...prev.slice(-2), { id, kind, text }]);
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
      if (generation === generationRef.current) {
        fillingRef.current = false;
        setLoading(false);
      }
    }
  }, [playlistId, token, setQueue]);

  // Load the deck.
  useEffect(() => {
    if (!token) return;
    digApi.genres(playlistId, token)
      .then(names => { playlistGenresRef.current = new Set(names.map(n => n.toLowerCase())); })
      .catch(() => {})
      .finally(() => fill());
  }, [playlistId, token, fill]);

  // Stop the snippet when leaving the page.
  useEffect(() => () => setIsPlaying(false), [setIsPlaying]);

  // Play the top card's snippet whenever it changes.
  const top = queue[0] ?? null;
  const nextCard = queue[1] ?? null;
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
    triggerFadeIn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topId, started]);

  // Preload next card's audio & seek to its drop cue in a muted offscreen element so swiping is instant.
  const preloadRef = useRef<HTMLAudioElement | null>(null);
  const nextCardUrl = nextCard?.track.audioUrl ?? null;
  const nextStartRatio = nextCard?.startRatio ?? 0.35;
  useEffect(() => {
    const pre = preloadRef.current;
    if (!pre || !nextCardUrl) return;
    const onMeta = () => {
      if (Number.isFinite(pre.duration) && pre.duration > 0) {
        pre.currentTime = pre.duration * nextStartRatio;
      }
    };
    pre.addEventListener("loadedmetadata", onMeta, { once: true });
    pre.src = nextCardUrl;
    pre.load();
    return () => {
      pre.removeEventListener("loadedmetadata", onMeta);
    };
  }, [nextCardUrl, nextStartRatio]);

  // Loop the snippet (until the user scrubs/jumps) and track playback position.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !top || !started) return;
    const startTime = () => (Number.isFinite(audio.duration) ? audio.duration * top.startRatio : 0);
    const onTime = () => {
      if (!freeRef.current) {
        const elapsed = audio.currentTime - startTime();
        if (elapsed >= SNIPPET_SECONDS || elapsed < -1) {
          audio.currentTime = startTime();
          triggerFadeIn();
        }
      }
      setPosition({
        current: audio.currentTime,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      });
    };
    const onEnded = () => {
      audio.currentTime = startTime();
      freeRef.current = false;
      setFree(false);
      triggerFadeIn();
      setTimeout(() => setIsPlaying(true), 0);
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", onEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topId, started, audioRef, setIsPlaying, triggerFadeIn]);

  const decide = useCallback((dir: SwipeDirection) => {
    const item = queueRef.current[0];
    if (!item || !token) return;
    const trackId = item.track.id;

    setExitDir(dir);
    setReturning(null);
    setQueue(queueRef.current.slice(1));
    setHistory(prev => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), { dir, item }]);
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
      .then(() => {
        if (newGenres.length > 0) {
          const list = newGenres.length === 1 ? newGenres[0] : `${newGenres.slice(0, -1).join(", ")} & ${newGenres.at(-1)}`;
          pushToast("unlock", `${list} unlocked — widening the dig`);
        }
      })
      .catch(err => {
        if (dir === "add") {
          onCountChange(-1);
          newGenres.forEach(g => playlistGenresRef.current.delete(g.toLowerCase()));
        }
        setStats(s => dir === "add" ? { ...s, added: s.added - 1 } : { ...s, skipped: s.skipped - 1 });
        setHistory(prev => prev.filter(h => h.item.track.id !== trackId));
        setExitDir(null);
        setQueue([item, ...queueRef.current.filter(i => i.track.id !== trackId)]);
        pushToast("error", errorText(err, dir === "add" ? "Couldn't add the track." : "Couldn't skip the track."));
      })
      .finally(() => {
        pendingIdsRef.current.delete(trackId);
        fill();
      });
  }, [token, playlistId, setQueue, onCountChange, pushToast, fill]);

  const undo = useCallback(async () => {
    if (history.length === 0 || !token) return;
    const entry = history[history.length - 1];
    const { dir, item } = entry;
    setHistory(prev => prev.slice(0, -1));
    try {
      if (dir === "add") {
        await playlistsApi.removeTrack(playlistId, item.track.id, token);
        onCountChange(-1);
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
      setHistory(prev => [...prev, entry]);
      pushToast("error", errorText(err, "Couldn't undo."));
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
      setHistory([]);
      setStats({ added: 0, skipped: 0 });
      setLoading(true);
      setQueue([]);
      await fill();
    } catch (err) {
      pushToast("error", errorText(err, "Couldn't restart the deck."));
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

  // Keyboard shortcuts.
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
    <div className="relative flex flex-1 flex-col items-center justify-center gap-5 sm:gap-6 px-4 pb-6 pt-2 min-h-0">
      {/* Offscreen audio element that pre-warms the next card's drop byte-range */}
      <audio ref={preloadRef} preload="auto" muted crossOrigin="anonymous" className="hidden" />

      {/* Toasts */}
      <div className="pointer-events-none absolute top-2 left-1/2 z-40 flex w-full max-w-sm -translate-x-1/2 flex-col items-center gap-2 px-4">
        <AnimatePresence>
          {toasts.map(t => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: -16, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.95 }}
              className={cn(
                "flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium shadow-2xl backdrop-blur-xl",
                t.kind === "unlock"
                  ? "border-white/15 bg-zinc-900/90 text-white"
                  : "border-red-900 bg-red-950/85 text-red-200"
              )}
            >
              {t.kind === "unlock" ? <Sparkles className="w-4 h-4 shrink-0 text-zinc-300" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
              <span className="truncate">{t.text}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Deck */}
      <div className="relative w-[min(88vw,380px)] h-[min(58dvh,540px)] min-h-[340px]">
        {showEmpty ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            className="absolute inset-0 flex flex-col items-center justify-center gap-4 rounded-3xl border border-white/10 bg-zinc-950/80 backdrop-blur-xl p-8 text-center"
          >
            <motion.div animate={{ rotate: [0, -10, 10, -6, 0] }} transition={{ duration: 1.2, delay: 0.2 }}>
              <PartyPopper className="w-12 h-12 text-zinc-300" />
            </motion.div>
            <h2 className="text-2xl font-black tracking-tight text-white">You&apos;ve dug through the whole crate</h2>
            <p className="text-sm text-zinc-400">
              Every track has either landed in <span className="text-white font-medium">{playlist.name}</span> or been skipped.
              {(stats.added > 0 || stats.skipped > 0) && <> This session: {stats.added} added, {stats.skipped} skipped.</>}
            </p>
            <div className="mt-2 flex flex-col sm:flex-row gap-2 w-full">
              <button
                onClick={restart}
                disabled={restarting}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black hover:bg-zinc-200 transition-colors disabled:opacity-60 cursor-pointer"
              >
                {restarting ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                Restart
              </button>
              <button
                onClick={onChangePlaylist}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-zinc-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                <Layers className="w-4 h-4" />
                Other playlist
              </button>
            </div>
            <p className="text-xs text-zinc-500">Restart brings back the tracks you skipped for this playlist.</p>
          </motion.div>
        ) : loading && queue.length === 0 ? (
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
              exit={{ opacity: 0, scale: 1.04 }}
              className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-3xl bg-black/60 backdrop-blur-sm text-white cursor-pointer"
            >
              <motion.span
                animate={{ scale: [1, 1.05, 1] }}
                transition={{ duration: 1.8, repeat: Infinity }}
                className="flex h-20 w-20 items-center justify-center rounded-full bg-white text-black shadow-2xl"
              >
                <Play className="w-9 h-9 ml-1" />
              </motion.span>
              <span className="text-lg font-bold tracking-tight">Start digging</span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* Controls: balanced symmetric columns around center Play/Pause */}
      {!showEmpty && (
        <div className="grid w-full max-w-[380px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 sm:gap-4">
          <div className="flex items-center justify-end gap-3 sm:gap-4">
            <ControlButton
              label={`Undo (Z)${history.length > 1 ? ` · ${history.length}` : ""}`}
              onClick={undo}
              disabled={history.length === 0}
              size="sm"
              className="text-zinc-300 border-white/15 hover:border-white/30 hover:text-white hover:bg-white/10"
            >
              <RotateCcw className="w-4 h-4" />
            </ControlButton>
            <ControlButton
              label="Skip (←)"
              onClick={() => decide("skip")}
              disabled={!top || !started}
              size="lg"
              className="text-rose-400 border-white/15 hover:border-rose-500/40 hover:bg-rose-500/10"
            >
              <X className="w-8 h-8" strokeWidth={2.75} />
            </ControlButton>
          </div>

          <ControlButton
            label={isPlaying ? "Pause (Space)" : "Play (Space)"}
            onClick={togglePlay}
            disabled={!top}
            size="sm"
            className="text-white border-white/20 hover:bg-white/10"
          >
            {started && isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </ControlButton>

          <div className="flex items-center justify-start gap-3 sm:gap-4">
            <ControlButton
              label="Add (→)"
              onClick={() => decide("add")}
              disabled={!top || !started}
              size="lg"
              className="text-emerald-400 border-white/15 hover:border-emerald-500/40 hover:bg-emerald-500/10"
            >
              <Heart className="w-8 h-8" fill="currentColor" />
            </ControlButton>
            <ControlButton
              label="Jump +15s (L)"
              onClick={() => jump(JUMP_SECONDS)}
              disabled={!top || !started}
              size="sm"
              className="text-zinc-300 border-white/15 hover:border-white/30 hover:text-white hover:bg-white/10"
            >
              <FastForward className="w-4 h-4" />
            </ControlButton>
          </div>
        </div>
      )}

      {!showEmpty && (
        <VolumeControl
          className="w-48 rounded-full border border-white/10 bg-black/50 backdrop-blur-xl px-4 py-2"
          iconClassName="text-zinc-400 group-hover:text-white"
        />
      )}

      {!showEmpty && (
        <p className="hidden md:block text-xs text-zinc-500">
          ← skip · → add · Z undo · J/L ±15s · drag waveform to scrub · Space play/pause · M mute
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
      whileHover={disabled ? undefined : { scale: 1.06 }}
      whileTap={disabled ? undefined : { scale: 0.88 }}
      className={cn(
        "flex items-center justify-center rounded-full border bg-black/55 backdrop-blur-xl transition-[background-color,border-color,color] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed",
        size === "lg" ? "h-16 w-16 sm:h-[68px] sm:w-[68px]" : "h-11 w-11",
        className
      )}
    >
      {children}
    </motion.button>
  );
}
