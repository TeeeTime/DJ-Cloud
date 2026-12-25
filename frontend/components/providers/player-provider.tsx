"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Track, isPlayableStatus } from "@/lib/data";
import { tracksApi, authApi, TrackFilters } from "@/lib/api";
import { usePagedTracks, FetchTracksPageParams } from "@/lib/use-paged-tracks";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { appendMediaToken, setMediaToken } from "@/lib/media-token";
import { useAuth } from "@/components/providers/auth-provider";

type FilterType = { type: 'all' | 'playlist' | 'genre', value: string };
type SortConfig = { key: keyof Track, direction: 'asc' | 'desc' } | null;

const DEFAULT_SORT_KEY = 'title';

interface PlayerContextType {
  isPlaying: boolean;
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  currentTrack: Track | null;
  setCurrentTrack: React.Dispatch<React.SetStateAction<Track | null>>;
  scratching: boolean;
  setScratching: React.Dispatch<React.SetStateAction<boolean>>;
  activeFilter: FilterType;
  setActiveFilter: React.Dispatch<React.SetStateAction<FilterType>>;
  sortConfig: SortConfig;
  setSortConfig: React.Dispatch<React.SetStateAction<SortConfig>>;
  tracks: Track[];
  activeTrackOrder: Track[];
  setActiveTrackOrder: React.Dispatch<React.SetStateAction<Track[] | null>>;
  // Lets the active view override what happens when skip-forward runs past the end of its order —
  // e.g. the Overview page's "new tracks" list extends itself instead of looping. Returns the new,
  // extended order, or null if there's genuinely nothing more (caller should then loop to the start).
  onOrderExhausted: (() => Promise<Track[] | null>) | null;
  setOnOrderExhausted: React.Dispatch<React.SetStateAction<(() => Promise<Track[] | null>) | null>>;
  tracksLoading: boolean;
  tracksLoadingMore: boolean;
  tracksError: string | null;
  hasMoreTracks: boolean;
  loadMoreTracks: () => void;
  refreshTracks: () => Promise<void>;
  // Patches one track in the library list in place (see usePagedTracks' patchTrack).
  patchTrack: (id: number, patch: Partial<Track>) => void;
  // Bumped by every refreshTracks() call, so views with their own track lists (genre, playlist,
  // overview) can refetch after an upload/edit/delete made anywhere in the app.
  tracksVersion: number;
  handleSort: (key: keyof Track) => void;
  themeIndex: number;
  setThemeIndex: React.Dispatch<React.SetStateAction<number>>;
  searchQuery: string;
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  trackFilters: TrackFilters;
  setTrackFilters: React.Dispatch<React.SetStateAction<TrackFilters>>;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  ambientMode: boolean;
  setAmbientMode: React.Dispatch<React.SetStateAction<boolean>>;
  toggleAmbientMode: () => void;
  ambientIntensity: number;
  setAmbientIntensity: (value: number) => void;
  ambientAudioReactive: boolean;
  setAmbientAudioReactive: (value: boolean) => void;
  // True while handleAudioError is minting a fresh media token and reloading the <audio> src —
  // BottomPlayer's play/pause-sync effect must not call .play() during this window (see there).
  audioNeedsRetry: boolean;
  // Plays `track` starting at `startRatio` (0..1) of its length instead of from 0 — Crate Digger's
  // mid-track snippets. The seek happens once the element has loaded the new track's metadata.
  playSnippet: (track: Track, startRatio: number) => void;
  // Playback volume 0..100, persisted in localStorage. Lives here (not in BottomPlayer) so pages
  // that hide the bottom bar, like Crate Digger, share the same value.
  volume: number;
  setVolume: (value: number) => void;
  toggleMute: () => void;
}

const PlayerContext = createContext<PlayerContextType | undefined>(undefined);

const fetchLibraryPage = (params: FetchTracksPageParams) => tracksApi.list(params);

const AMBIENT_STORAGE_KEY = "djcloud_ambient_mode";
const AMBIENT_INTENSITY_STORAGE_KEY = "djcloud_ambient_intensity";
const AMBIENT_AUDIO_REACTIVE_STORAGE_KEY = "djcloud_ambient_audio_reactive";
const DEFAULT_AMBIENT_INTENSITY = 50;
const VOLUME_STORAGE_KEY = "djcloud_volume";
const DEFAULT_VOLUME = 80;

function loadStoredVolume(): number {
  if (typeof window === "undefined") return DEFAULT_VOLUME;
  try {
    const saved = localStorage.getItem(VOLUME_STORAGE_KEY);
    const parsed = saved !== null ? parseFloat(saved) : NaN;
    return !isNaN(parsed) ? Math.max(0, Math.min(100, parsed)) : DEFAULT_VOLUME;
  } catch {
    return DEFAULT_VOLUME;
  }
}

function loadStoredAmbient(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(AMBIENT_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function loadStoredAmbientIntensity(): number {
  if (typeof window === "undefined") return DEFAULT_AMBIENT_INTENSITY;
  try {
    const raw = localStorage.getItem(AMBIENT_INTENSITY_STORAGE_KEY);
    if (raw === null) return DEFAULT_AMBIENT_INTENSITY;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.min(100, Math.max(0, Math.round(parsed))) : DEFAULT_AMBIENT_INTENSITY;
  } catch {
    return DEFAULT_AMBIENT_INTENSITY;
  }
}

function loadStoredAmbientAudioReactive(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = localStorage.getItem(AMBIENT_AUDIO_REACTIVE_STORAGE_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);
  const [scratching, setScratching] = useState(false);
  const [ambientMode, setAmbientMode] = useState(loadStoredAmbient);
  const [ambientIntensity, setAmbientIntensityState] = useState(loadStoredAmbientIntensity);
  const [ambientAudioReactive, setAmbientAudioReactiveState] = useState(loadStoredAmbientAudioReactive);

  const toggleAmbientMode = useCallback(() => {
    setAmbientMode(prev => {
      const next = !prev;
      try {
        localStorage.setItem(AMBIENT_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  }, []);

  const setAmbientIntensity = useCallback((value: number) => {
    const clamped = Math.min(100, Math.max(0, Math.round(value)));
    setAmbientIntensityState(clamped);
    try {
      localStorage.setItem(AMBIENT_INTENSITY_STORAGE_KEY, String(clamped));
    } catch {}
  }, []);

  const setAmbientAudioReactive = useCallback((value: boolean) => {
    setAmbientAudioReactiveState(value);
    try {
      localStorage.setItem(AMBIENT_AUDIO_REACTIVE_STORAGE_KEY, String(value));
    } catch {}
  }, []);
  const [activeFilter, setActiveFilter] = useState<FilterType>({ type: 'all', value: 'All Tracks' });
  const [sortConfig, setSortConfig] = useState<SortConfig>(null);
  const [themeIndex, setThemeIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebouncedValue(searchQuery);
  const [trackFilters, setTrackFilters] = useState<TrackFilters>({});
  const audioRef = React.useRef<HTMLAudioElement>(null);
  const { token: authToken } = useAuth();
  const [audioNeedsRetry, setAudioNeedsRetry] = useState(false);
  const [registeredOrder, setRegisteredOrder] = useState<Track[] | null>(null);
  const [onOrderExhausted, setOnOrderExhausted] = useState<(() => Promise<Track[] | null>) | null>(null);

  const {
    tracks,
    isLoading: tracksLoading,
    isLoadingMore: tracksLoadingMore,
    error: tracksError,
    hasMore: hasMoreTracks,
    loadMore: loadMoreTracks,
    reset: resetTracks,
    patchTrack,
  } = usePagedTracks({
    query: debouncedSearchQuery,
    sortConfig,
    defaultSortKey: DEFAULT_SORT_KEY,
    fetchPage: fetchLibraryPage,
    filters: trackFilters,
  });

  const [tracksVersion, setTracksVersion] = useState(0);

  const refreshTracks = useCallback(async () => {
    resetTracks();
    setTracksVersion(v => v + 1);
  }, [resetTracks]);

  // Default to the first ready track once the library loads, without forcing playback — a
  // not-yet-processed track (no preview available yet) must never be auto-selected.
  const currentTrack = selectedTrack ?? tracks.find(t => isPlayableStatus(t.status)) ?? null;

  // The <audio> element's src is derived fresh from currentTrack (not read directly off the frozen
  // currentTrack.audioUrl field, whose baked-in media token — see lib/data.ts — can be stale, e.g.
  // unset on first paint before AuthProvider's token fetch resolves). handleAudioError below can
  // override it with a freshly re-minted one via retriedAudioSrc — also doubling as the "already
  // retried this track" guard, since it's non-null only after a retry — cleared whenever the track
  // itself changes, using the same compare-during-render reset idiom as TrackThumbnail/TrackCover
  // (see track-row-parts.tsx) rather than an effect, so it doesn't cost an extra render pass.
  //
  // Memoized on activeTrackId (currentTrack?.id gated on auth) — NOT recomputed on every render —
  // because appendMediaToken reads a mutable module-level token (lib/media-token.ts) that
  // AuthProvider rotates on a timer outside React. Recomputing this on every render would pick up
  // whatever token happens to be current right now, and any unrelated state change owned by this
  // provider (ambientMode, search, sort, filters, ...) would then swap the live <audio> element's
  // src mid-playback — which aborts and reloads the stream per the HTML media spec, with nothing
  // left to resume it. Gating on Boolean(authToken) (not the raw JWT string, which rotates hourly)
  // avoids unauthenticated 401/ORB loads on `/` or `/login` while immediately building a tokenized
  // URL once signed in without reloading mid-playback on JWT refreshes.
  const isAuthenticated = Boolean(authToken);
  const activeTrackId = isAuthenticated ? (currentTrack?.id ?? null) : null;
  const baseAudioSrc = useMemo(
    () => (activeTrackId !== null ? appendMediaToken(tracksApi.audioUrl(activeTrackId)) : undefined),
    [activeTrackId]
  );
  const [retriedAudioSrc, setRetriedAudioSrc] = useState<string | undefined>(undefined);
  const [prevTrackId, setPrevTrackId] = useState<number | null>(null);
  if (activeTrackId !== prevTrackId) {
    setPrevTrackId(activeTrackId);
    setRetriedAudioSrc(undefined);
  }
  const audioSrc = retriedAudioSrc ?? baseAudioSrc;

  // Whichever view is currently mounted (genre/playlist/overview) can override this with its own
  // visible order; falls back to the library list when nothing has registered one.
  const activeTrackOrder = registeredOrder ?? tracks;

  // The media token embedded in audioSrc is short-lived — if it's missing (first-paint race, before
  // the initial media-token fetch resolves) or has expired (idle for a while), mint a fresh one and
  // retry the same track once instead of leaving playback stuck on 401.
  const handleAudioError = useCallback(async () => {
    if (!currentTrack || !authToken || retriedAudioSrc !== undefined) return;
    setAudioNeedsRetry(true);

    try {
      const { token } = await authApi.mediaToken(authToken);
      setMediaToken(token);
      setRetriedAudioSrc(appendMediaToken(tracksApi.audioUrl(currentTrack.id)));
    } finally {
      // Flip back regardless of outcome — on genuine failure, the play/pause-sync effect below
      // re-running is what surfaces the real error instead of leaving playback silently stuck.
      setAudioNeedsRetry(false);
    }
  }, [currentTrack, authToken, retriedAudioSrc]);

  const [volume, setVolumeState] = useState(loadStoredVolume);
  // Last non-zero volume, so unmuting has something to restore to — whether volume hit 0 via the
  // mute button or by dragging the slider all the way down.
  const previousVolumeRef = React.useRef(volume > 0 ? volume : DEFAULT_VOLUME);

  const setVolume = useCallback((value: number) => {
    if (typeof value !== "number" || isNaN(value)) return;
    const clamped = Math.max(0, Math.min(100, value));
    if (clamped > 0) previousVolumeRef.current = clamped;
    setVolumeState(clamped);
  }, []);

  const toggleMute = useCallback(() => {
    setVolumeState(v => (v === 0 ? previousVolumeRef.current : 0));
  }, []);

  // Push volume to the <audio> element and persist it.
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume / 100;
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, volume.toString());
    } catch {
      // Storage may be unavailable (private browsing, blocked site data, etc.) — volume still
      // works for this session, it just won't persist.
    }
  }, [volume]);

  // Start offset waiting for the next loadedmetadata (see playSnippet).
  const pendingStartRatioRef = React.useRef<number | null>(null);

  const playSnippet = useCallback((track: Track, startRatio: number) => {
    const audio = audioRef.current;
    const ratio = Math.min(0.95, Math.max(0, startRatio));
    if (audio && currentTrack?.id === track.id && audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
      // Same track already loaded (e.g. undo brought it back): no loadedmetadata will fire again.
      pendingStartRatioRef.current = null;
      audio.currentTime = audio.duration * ratio;
    } else {
      pendingStartRatioRef.current = ratio;
    }
    setSelectedTrack(track);
    setIsPlaying(true);
  }, [currentTrack?.id]);

  const handleLoadedMetadata = useCallback(() => {
    const audio = audioRef.current;
    const ratio = pendingStartRatioRef.current;
    if (!audio || ratio === null || !Number.isFinite(audio.duration)) return;
    pendingStartRatioRef.current = null;
    audio.currentTime = audio.duration * ratio;
  }, []);

  const handleSort = (key: keyof Track) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  return (
    <PlayerContext.Provider value={{
      isPlaying,
      setIsPlaying,
      currentTrack,
      setCurrentTrack: setSelectedTrack,
      scratching,
      setScratching,
      activeFilter,
      setActiveFilter,
      sortConfig,
      setSortConfig,
      tracks,
      activeTrackOrder,
      setActiveTrackOrder: setRegisteredOrder,
      onOrderExhausted,
      setOnOrderExhausted,
      tracksLoading,
      tracksLoadingMore,
      tracksError,
      hasMoreTracks,
      loadMoreTracks,
      refreshTracks,
      patchTrack,
      tracksVersion,
      themeIndex,
      setThemeIndex,
      searchQuery,
      setSearchQuery,
      trackFilters,
      setTrackFilters,
      audioRef,
      audioNeedsRetry,
      handleSort,
      ambientMode,
      setAmbientMode,
      toggleAmbientMode,
      ambientIntensity,
      setAmbientIntensity,
      ambientAudioReactive,
      setAmbientAudioReactive,
      playSnippet,
      volume,
      setVolume,
      toggleMute,
    }}>
      {/* Hidden Audio Element for actual playback */}
      <audio
        ref={audioRef}
        src={audioSrc}
        onEnded={() => setIsPlaying(false)}
        onError={handleAudioError}
        onLoadedMetadata={handleLoadedMetadata}
        preload="metadata"
      />
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  const context = useContext(PlayerContext);
  if (context === undefined) {
    throw new Error("usePlayer must be used within a PlayerProvider");
  }
  return context;
}
