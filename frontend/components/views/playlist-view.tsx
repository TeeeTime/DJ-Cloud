"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Play, Pause, Ban, Download, Pencil, Trash, MoreHorizontal, Loader2, AlertCircle, UserRound, UsersRound, Bell, BellOff, Cloud, CloudCheck, Menu as MenuIcon, Search, ArrowUpDown, ChevronUp, ChevronDown, Copy, RefreshCw } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/components/providers/auth-provider";
import { usePlayer } from "@/components/providers/player-provider";
import { usePlaylists } from "@/components/providers/playlist-provider";
import { Track, formatDateAdded, isPlayableStatus } from "@/lib/data";
import { ApiError, PageResponse, PlaylistDetailResponse, TrackResponse, playlistsApi, tracksApi } from "@/lib/api";
import { downloadFile } from "@/lib/download";
import { usePagedTracks, FetchTracksPageParams } from "@/lib/use-paged-tracks";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { Sidebar } from "@/components/layout/sidebar";
import { StatusBadge, TrackThumbnail } from "./track-row-parts";
import { GenreLinks } from "./genre-links";
import { AddToPlaylistMenu } from "./add-to-playlist-menu";
import { PlaylistTrackSearch } from "./playlist-track-search";
import { TrackEditDialog } from "./track-edit-dialog";
import { TrackDeleteDialog } from "./track-delete-dialog";
import { EditPlaylistDialog } from "./edit-playlist-dialog";
import { DeletePlaylistDialog } from "./delete-playlist-dialog";
import { CopyPlaylistDialog } from "./copy-playlist-dialog";

type SortConfig = { key: keyof Track, direction: 'asc' | 'desc' } | null;

const DEFAULT_SORT_KEY = 'position';

/** Minimum pointer travel (px) before a press-and-hold on a row is treated as a drag rather than a click. */
const DRAG_THRESHOLD = 5;

/** Never resolves — used while waiting for the auth token so no spurious error briefly flashes. */
function pendingForever<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

/**
 * The id of the track that should sit directly above `gap` (a boundary index into `tracksArr`,
 * 0..length) once the drag completes — `null` means "top of list". Walks backward from the gap
 * to skip past the dragged track's own current row, so dropping a track back next to itself
 * resolves to the same neighbor it already has instead of to itself.
 */
function resolveAfterTrackId(tracksArr: Track[], gap: number, draggedId: number): number | null {
  for (let i = gap - 1; i >= 0; i--) {
    if (tracksArr[i].id !== draggedId) return tracksArr[i].id;
  }
  return null;
}

interface PlaylistViewProps {
  playlistId: number;
}

// A 404 here only ever means the playlist doesn't exist — visibility no longer gates access.
function describeLoadError(err: unknown): string {
  return err instanceof ApiError && err.status === 404
    ? "Playlist not found."
    : "Could not load this playlist.";
}

export function PlaylistView({ playlistId }: PlaylistViewProps) {
  const { token, user } = useAuth();
  const { currentTrack, setCurrentTrack, isPlaying, setIsPlaying, setActiveTrackOrder, tracksVersion, patchTrack: patchLibraryTrack } = usePlayer();
  const { refreshPlaylists } = usePlaylists();
  const canUpload = user?.role === 'EDITOR' || user?.role === 'ADMIN';

  const [detail, setDetail] = useState<PlaylistDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [sortConfig, setSortConfig] = useState<SortConfig>(null);
  const debouncedSearchQuery = useDebouncedValue(searchQuery);

  const fetchPlaylistTracksPage = useCallback((params: FetchTracksPageParams): Promise<PageResponse<TrackResponse>> => {
    if (!token) return pendingForever();
    return playlistsApi.getTracks(playlistId, params, token);
  }, [playlistId, token]);

  const {
    tracks,
    setTracks,
    isLoading: tracksLoading,
    isLoadingMore: tracksLoadingMore,
    error: tracksListError,
    hasMore: hasMoreTracks,
    loadMore: loadMoreTracks,
    reset: resetTracks,
    patchTrack,
  } = usePagedTracks({
    query: debouncedSearchQuery,
    sortConfig,
    defaultSortKey: DEFAULT_SORT_KEY,
    fetchPage: fetchPlaylistTracksPage,
    refreshKey: tracksVersion,
  });

  // Skip-forward/back in the bottom player should follow this playlist's own visible order while
  // it's the active view, reverting to the library default when the user navigates away.
  useEffect(() => {
    setActiveTrackOrder(tracks);
  }, [tracks, setActiveTrackOrder]);

  useEffect(() => () => setActiveTrackOrder(null), [setActiveTrackOrder]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || !hasMoreTracks) return;

    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) loadMoreTracks();
    }, { root: scrollContainerRef.current, rootMargin: "200px" });

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreTracks, loadMoreTracks]);

  // Manual drag-to-reorder is only meaningful in the persisted custom order view — once a column
  // is sorted or a search is active, the rendered list isn't the playlist's own order anymore.
  const canDrag = sortConfig === null && !debouncedSearchQuery && !!detail?.canEditTracks;

  const tableWrapperRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const wasDraggingRef = useRef(false);
  const latestPointerRef = useRef<{ x: number; y: number } | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastGapRef = useRef<number | null>(null);

  const [draggingTrackId, setDraggingTrackId] = useState<number | null>(null);
  const [dragGapIndex, setDragGapIndex] = useState<number | null>(null);

  // A gap right against the dragged track's own current spot is a no-op drop (it would land
  // back exactly where it started), so the insertion line shouldn't render there at all.
  const draggedOriginalIndex = draggingTrackId !== null
    ? tracks.findIndex((t) => t.id === draggingTrackId)
    : -1;
  const showInsertionLineAt = (gapIndex: number) =>
    draggingTrackId !== null && dragGapIndex === gapIndex &&
    gapIndex !== draggedOriginalIndex && gapIndex !== draggedOriginalIndex + 1;

  /** The boundary index (0..tracksArr.length) the pointer is currently over, or null off any row/edge. */
  const computeGapIndexFor = (tracksArr: Track[], clientX: number, clientY: number): number | null => {
    const hoveredRow = document.elementsFromPoint(clientX, clientY)
      .map((el) => (el instanceof HTMLElement ? el.closest<HTMLElement>('tr[data-track-id]') : null))
      .find((el): el is HTMLElement => el !== null);

    if (hoveredRow) {
      const index = tracksArr.findIndex((t) => String(t.id) === hoveredRow.dataset.trackId);
      if (index !== -1) {
        const rect = hoveredRow.getBoundingClientRect();
        return clientY < rect.top + rect.height / 2 ? index : index + 1;
      }
    }

    const wrapperRect = tableWrapperRef.current?.getBoundingClientRect();
    if (wrapperRect) {
      if (clientY <= wrapperRect.top) return 0;
      if (clientY >= wrapperRect.bottom) return tracksArr.length;
    }
    return null;
  };

  const finishDrag = (draggedId: number, gap: number | null) => {
    if (gap === null) return;
    const originalIndex = tracks.findIndex((t) => t.id === draggedId);
    if (originalIndex === -1) return;
    if (gap === originalIndex || gap === originalIndex + 1) return; // dropped back where it started

    const afterTrackId = resolveAfterTrackId(tracks, gap, draggedId);

    const reordered = [...tracks];
    const [moved] = reordered.splice(originalIndex, 1);
    reordered.splice(gap > originalIndex ? gap - 1 : gap, 0, moved);
    setTracks(reordered);

    if (!token) return;
    playlistsApi.reorderTrack(playlistId, draggedId, afterTrackId, token).catch((err) => {
      console.error(err instanceof ApiError ? err.message : err);
      resetTracks();
    });
  };

  const startPotentialDrag = (e: React.PointerEvent<HTMLTableRowElement>, track: Track) => {
    if (!canDrag || e.button !== 0 || e.pointerType === "touch") return;

    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    const handleMove = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
        dragging = true;
        wasDraggingRef.current = true;
        lastGapRef.current = null;
        setDraggingTrackId(track.id);
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
      }

      latestPointerRef.current = { x: ev.clientX, y: ev.clientY };
      if (rafIdRef.current == null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          const pos = latestPointerRef.current;
          if (!pos) return;
          if (labelRef.current) {
            labelRef.current.style.transform = `translate(${pos.x + 16}px, ${pos.y + 16}px)`;
          }
          const gap = computeGapIndexFor(tracks, pos.x, pos.y);
          if (gap !== null) {
            lastGapRef.current = gap;
            setDragGapIndex((prev) => (prev === gap ? prev : gap));
          }
        });
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      if (rafIdRef.current != null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setDraggingTrackId(null);
      setDragGapIndex(null);

      // A completed drag normally gets its trailing click (fired on whatever's under the
      // pointer at release) suppressed by that row's onClick checking wasDraggingRef. But
      // releasing over the insertion line itself — the actual drop target the user is aiming
      // for — hits a pointer-events-none spacer row with no onClick, so no click fires at all
      // and the flag would otherwise stay stuck true, silently swallowing the *next* unrelated
      // click anywhere in the list. Clear it a tick later so an in-gesture click (if any) still
      // sees it first, but it can never leak into a later click.
      if (dragging) {
        setTimeout(() => { wasDraggingRef.current = false; }, 0);
      }
    };

    const handleUp = (ev: PointerEvent) => {
      if (dragging) {
        const gap = computeGapIndexFor(tracks, ev.clientX, ev.clientY) ?? lastGapRef.current;
        finishDrag(track.id, gap);
      }
      cleanup();
    };

    const handleCancel = () => cleanup();

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
  };

  const handleSort = (key: keyof Track) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const renderSortIcon = (key: keyof Track) => {
    if (sortConfig?.key !== key) return <ArrowUpDown className="w-3 h-3 ml-1 opacity-20 group-hover:opacity-100 transition-opacity" />;
    if (sortConfig.direction === 'asc') return <ChevronUp className="w-3 h-3 ml-1 text-white" />;
    return <ChevronDown className="w-3 h-3 ml-1 text-white" />;
  };

  const [trackToEdit, setTrackToEdit] = useState<Track | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);

  const [trackToDelete, setTrackToDelete] = useState<Track | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const [editPlaylistOpen, setEditPlaylistOpen] = useState(false);
  const [deletePlaylistOpen, setDeletePlaylistOpen] = useState(false);
  const [copyPlaylistOpen, setCopyPlaylistOpen] = useState(false);

  const [downloadingTrackId, setDownloadingTrackId] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [isDownloadingPlaylist, setIsDownloadingPlaylist] = useState(false);
  const [playlistDownloadError, setPlaylistDownloadError] = useState<string | null>(null);

  const isOwner = !!detail && !!user && detail.ownerUsername === user.username;

  const handleDownloadTrack = async (track: Track) => {
    if (!token) return;
    setDownloadingTrackId(track.id);
    setDownloadError(null);
    try {
      await downloadFile(tracksApi.downloadUrl(track.id), token, `${track.title} - ${track.artist}.${track.format.toLowerCase()}`);
    } catch (err) {
      setDownloadError(err instanceof ApiError ? err.message : "Download failed. Please try again.");
    } finally {
      setDownloadingTrackId(null);
    }
  };

  const [reanalyzingTrackId, setReanalyzingTrackId] = useState<number | null>(null);
  const [reanalyzeError, setReanalyzeError] = useState<string | null>(null);

  const handleReanalyzeTrack = async (track: Track) => {
    if (!token) return;
    setReanalyzingTrackId(track.id);
    setReanalyzeError(null);
    try {
      await tracksApi.reanalyze(track.id, token);
      // The backend just set it to QUEUED — mirror that locally (here and in the library list) so
      // the row turns unplayable and the active-tracks poll flips it back once it's READY again.
      patchTrack(track.id, { status: 'QUEUED' });
      patchLibraryTrack(track.id, { status: 'QUEUED' });
    } catch (err) {
      setReanalyzeError(err instanceof ApiError ? err.message : "Reanalysis failed. Please try again.");
    } finally {
      setReanalyzingTrackId(null);
    }
  };

  const handleDownloadPlaylist = async () => {
    if (!token || !detail) return;
    setIsDownloadingPlaylist(true);
    setPlaylistDownloadError(null);
    try {
      await downloadFile(playlistsApi.downloadUrl(playlistId), token, `${detail.name}.zip`);
    } catch (err) {
      setPlaylistDownloadError(err instanceof ApiError ? err.message : "Download failed. Please try again.");
    } finally {
      setIsDownloadingPlaylist(false);
    }
  };

  const applyDetail = useCallback((result: PlaylistDetailResponse) => {
    setDetail(result);
    setError(null);
  }, []);

  // The .then/.catch/.finally chain must be written inline in the effect — delegating to a
  // called function (even an async one) trips react-hooks/set-state-in-effect.
  useEffect(() => {
    if (!token) return;
    playlistsApi.get(playlistId, token)
      .then((result) => {
        applyDetail(result);
        refreshPlaylists();
      })
      .catch((err) => setError(describeLoadError(err)));
    // tracksVersion: re-read the detail (track count etc.) after uploads/edits made elsewhere.
  }, [playlistId, token, applyDetail, refreshPlaylists, tracksVersion]);

  const reload = useCallback(async () => {
    if (!token) return;
    try {
      const result = await playlistsApi.get(playlistId, token);
      applyDetail(result);
    } catch (err) {
      setError(describeLoadError(err));
    }
    resetTracks();
  }, [playlistId, token, applyDetail, resetTracks]);

  const handleRemove = async (trackId: number) => {
    if (!token) return;
    try {
      const updated = await playlistsApi.removeTrack(playlistId, trackId, token);
      setDetail(updated);
      resetTracks();
    } catch (err) {
      console.error(err instanceof ApiError ? err.message : err);
    }
  };

  const toggleSubscribe = async () => {
    if (!token || !detail) return;
    try {
      const updated = detail.subscribed
        ? await playlistsApi.unsubscribe(playlistId, token)
        : await playlistsApi.subscribe(playlistId, token);
      setDetail(updated);
      refreshPlaylists();
    } catch (err) {
      console.error(err instanceof ApiError ? err.message : err);
    }
  };

  const toggleSync = async () => {
    if (!token || !detail) return;
    try {
      const updated = detail.syncEnabled
        ? await playlistsApi.disableSync(playlistId, token)
        : await playlistsApi.enableSync(playlistId, token);
      setDetail(updated);
      refreshPlaylists();
    } catch (err) {
      console.error(err instanceof ApiError ? err.message : err);
    }
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-zinc-950/30 ambient-surface-main relative h-full">
      <header className="min-h-20 h-auto py-3 md:py-0 md:h-20 flex items-center justify-between px-4 md:px-8 border-b border-zinc-900 bg-black/50 backdrop-blur-xl ambient-surface-header sticky top-0 z-10 shrink-0 gap-4">
        <div className="flex flex-wrap md:flex-nowrap items-center gap-2.5 md:gap-4 flex-1 min-w-0">
          <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <SheetTrigger render={<Button variant="ghost" size="icon" className="md:hidden text-zinc-400 hover:text-white shrink-0" />}>
              <MenuIcon className="w-5 h-5" />
            </SheetTrigger>
            <SheetContent side="left" className="p-0 bg-black border-r border-zinc-900 data-[side=left]:w-64 data-[side=left]:sm:max-w-64">
              <SheetTitle className="sr-only">Navigation Menu</SheetTitle>
              <Sidebar isMobile={true} onNavigate={() => setMobileMenuOpen(false)} />
            </SheetContent>
          </Sheet>

          <div className="relative flex-1 md:flex-initial md:w-full max-w-xs group">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 group-focus-within:text-white transition-colors" />
            <Input
              placeholder="Search this playlist..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 bg-black border-zinc-800 text-white focus-visible:ring-1 focus-visible:ring-zinc-700 focus-visible:border-zinc-700 transition-all rounded-md h-10 placeholder:text-zinc-600"
            />
          </div>

          {detail?.canEditTracks && (
            <div className="basis-full md:basis-auto md:w-full md:max-w-md">
              <PlaylistTrackSearch playlistId={playlistId} onTrackAdded={reload} />
            </div>
          )}
        </div>
      </header>

      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto pb-6">
        <div className="px-4 py-6 md:px-8 md:py-8">
          <div className="flex items-center gap-3 mb-6 md:mb-8 min-w-0">
            <div className="min-w-0 flex-1 md:flex-initial">
              <div className="flex flex-wrap items-center gap-2 md:gap-3">
                <h2 className="text-2xl md:text-3xl font-bold text-white tracking-tight truncate">
                  {detail?.name ?? "Playlist"}
                </h2>
                {detail && (
                  <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-500 border border-zinc-800 rounded-full px-2.5 py-1 ambient-badge">
                    {detail.isPublic ? <UsersRound className="w-3 h-3" /> : <UserRound className="w-3 h-3" />}
                    {detail.isPublic ? "Collaborative" : "Solo"}
                  </span>
                )}
              </div>
              {detail && (
                <p className="text-zinc-500 text-sm mt-0.5">By {detail.ownerUsername}</p>
              )}
            </div>
            {detail && (
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleSync}
                title={detail.syncEnabled ? "Syncing to Desktop" : "Sync to Desktop"}
                className="text-zinc-500 hover:text-white hover:bg-zinc-800/50"
              >
                {detail.syncEnabled ? <CloudCheck className="w-4 h-4" /> : <Cloud className="w-4 h-4" />}
              </Button>
            )}
            {detail && (
              <DropdownMenu>
                <DropdownMenuTrigger render={
                  <button className="ml-auto shrink-0 flex items-center justify-center h-8 w-8 text-zinc-500 hover:text-white hover:bg-zinc-800/50 data-[state=open]:bg-zinc-800/50 data-[state=open]:text-white rounded-md transition-colors outline-none cursor-pointer">
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                } />
                <DropdownMenuContent align="end" className="w-52 bg-zinc-950 border-zinc-800 text-zinc-300 rounded-lg p-1 shadow-2xl">
                  <DropdownMenuItem
                    onClick={handleDownloadPlaylist}
                    disabled={isDownloadingPlaylist}
                    className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                  >
                    {isDownloadingPlaylist ? (
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4 mr-2" />
                    )}
                    <span className="text-sm">Download</span>
                  </DropdownMenuItem>
                  {!isOwner && (
                    <DropdownMenuItem
                      onClick={toggleSubscribe}
                      className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                    >
                      {detail.subscribed ? <BellOff className="w-4 h-4 mr-2" /> : <Bell className="w-4 h-4 mr-2" />}
                      <span className="text-sm">{detail.subscribed ? "Unsubscribe" : "Subscribe"}</span>
                    </DropdownMenuItem>
                  )}
                  {canUpload && (
                    <DropdownMenuItem
                      onClick={() => setCopyPlaylistOpen(true)}
                      className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                    >
                      <Copy className="w-4 h-4 mr-2" /> <span className="text-sm">Copy Playlist</span>
                    </DropdownMenuItem>
                  )}
                  {isOwner && (
                    <>
                      <DropdownMenuItem
                        onClick={() => setEditPlaylistOpen(true)}
                        className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                      >
                        <Pencil className="w-4 h-4 mr-2" /> <span className="text-sm">Edit Playlist</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => setDeletePlaylistOpen(true)}
                        className="focus:!bg-red-950/50 focus:!text-red-400 hover:!bg-red-950/50 hover:!text-red-400 text-red-500 cursor-pointer rounded-md py-2"
                      >
                        <Trash className="w-4 h-4 mr-2" /> <span className="text-sm">Delete Playlist</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          {playlistDownloadError && (
            <div className="mb-6 flex items-center gap-2 text-sm text-red-400 border border-red-950 bg-red-950/20 rounded-lg px-4 py-3">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {playlistDownloadError}
            </div>
          )}

          {error ? (
            <div className="rounded-xl border border-zinc-900 bg-black/50 ambient-surface-card py-24 flex flex-col items-center justify-center gap-3 text-center">
              <AlertCircle className="w-6 h-6 text-zinc-600" />
              <p className="text-zinc-400 text-sm">{error}</p>
            </div>
          ) : (
          <div ref={tableWrapperRef} className="rounded-xl border border-zinc-900 bg-black/50 ambient-surface-card overflow-hidden w-full">
            {tracksListError && (
              <div className="m-4 flex items-center gap-2 text-sm text-red-400 border border-red-950 bg-red-950/20 rounded-lg px-4 py-3">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {tracksListError}
              </div>
            )}
            {downloadError && (
              <div className="m-4 flex items-center gap-2 text-sm text-red-400 border border-red-950 bg-red-950/20 rounded-lg px-4 py-3">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {downloadError}
              </div>
            )}
            {reanalyzeError && (
              <div className="m-4 flex items-center gap-2 text-sm text-red-400 border border-red-950 bg-red-950/20 rounded-lg px-4 py-3">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {reanalyzeError}
              </div>
            )}
            <Table className="table-fixed w-full">
              <TableHeader className="bg-zinc-900/30 select-none">
                <TableRow className="border-zinc-900 hover:bg-transparent">
                  <TableHead className="w-10 md:w-[4%] text-center h-11">#</TableHead>
                  <TableHead
                    className="w-auto md:w-[21%] text-xs font-semibold uppercase tracking-wider text-zinc-500 cursor-pointer hover:text-white transition-colors group h-11"
                    onClick={() => handleSort('title')}
                  >
                    <div className="flex items-center">Title {renderSortIcon('title')}</div>
                  </TableHead>
                  <TableHead
                    className="hidden md:table-cell md:w-[15%] text-xs font-semibold uppercase tracking-wider text-zinc-500 cursor-pointer hover:text-white transition-colors group h-11"
                    onClick={() => handleSort('artist')}
                  >
                    <div className="flex items-center">Artist {renderSortIcon('artist')}</div>
                  </TableHead>
                  <TableHead className="hidden md:table-cell md:w-[13%] text-xs font-semibold uppercase tracking-wider text-zinc-500 h-11">Genre</TableHead>
                  <TableHead
                    className="hidden md:table-cell md:w-[7%] text-xs font-semibold uppercase tracking-wider text-zinc-500 cursor-pointer hover:text-white transition-colors group h-11"
                    onClick={() => handleSort('bpm')}
                  >
                    <div className="flex items-center">BPM {renderSortIcon('bpm')}</div>
                  </TableHead>
                  <TableHead className="hidden md:table-cell md:w-[7%] text-xs font-semibold uppercase tracking-wider text-zinc-500 h-11">Key</TableHead>
                  <TableHead
                    className="hidden md:table-cell md:w-[11%] text-xs font-semibold uppercase tracking-wider text-zinc-500 cursor-pointer hover:text-white transition-colors group h-11"
                    onClick={() => handleSort('addedAt')}
                  >
                    <div className="flex items-center">Date Added {renderSortIcon('addedAt')}</div>
                  </TableHead>
                  <TableHead
                    className="hidden md:table-cell md:w-[8%] text-xs font-semibold uppercase tracking-wider text-zinc-500 cursor-pointer hover:text-white transition-colors group h-11"
                    onClick={() => handleSort('durationSeconds')}
                  >
                    <div className="flex items-center">Length {renderSortIcon('durationSeconds')}</div>
                  </TableHead>
                  <TableHead className="hidden md:table-cell md:w-[7%] text-xs font-semibold uppercase tracking-wider text-zinc-500 h-11">Status</TableHead>
                  <TableHead className="w-12 md:w-[7%] text-right text-xs font-semibold uppercase tracking-wider text-zinc-500 h-11"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tracks.map((track, index) => (
                  <React.Fragment key={track.id}>
                    {showInsertionLineAt(index) && (
                      <TableRow className="border-none hover:bg-transparent pointer-events-none">
                        <TableCell colSpan={10} className="hidden md:table-cell h-0 p-0">
                          <div className="h-[2px] bg-white rounded-full" />
                        </TableCell>
                        <TableCell colSpan={3} className="md:hidden h-0 p-0">
                          <div className="h-[2px] bg-white rounded-full" />
                        </TableCell>
                      </TableRow>
                    )}
                    <TableRow
                      data-track-id={track.id}
                      className={`border-zinc-900 hover:bg-zinc-900/40 group transition-colors ${isPlayableStatus(track.status) ? 'cursor-pointer' : 'cursor-not-allowed'} ${currentTrack?.id === track.id ? 'bg-zinc-900/20' : ''} ${draggingTrackId === track.id ? 'bg-zinc-900/40' : ''}`}
                      onPointerDown={(e) => startPotentialDrag(e, track)}
                      onClick={() => {
                        if (wasDraggingRef.current) {
                          wasDraggingRef.current = false;
                          return;
                        }
                        if (!isPlayableStatus(track.status)) return;
                        if (currentTrack?.id === track.id) {
                          setIsPlaying(!isPlaying);
                        } else {
                          setCurrentTrack(track);
                          setIsPlaying(true);
                        }
                      }}
                    >
                    <TableCell className="w-10 md:w-12 text-center text-zinc-600 relative">
                      <span className={`transition-opacity ${currentTrack?.id === track.id ? 'opacity-0' : 'group-hover:opacity-0'}`}>{index + 1}</span>
                      <div className={`absolute inset-0 flex items-center justify-center transition-opacity ${currentTrack?.id === track.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                        {!isPlayableStatus(track.status) ? (
                          <Ban className="w-4 h-4 text-zinc-600" />
                        ) : currentTrack?.id === track.id && isPlaying ? (
                          <Pause className="w-4 h-4 text-white fill-white" />
                        ) : (
                          <Play className="w-4 h-4 text-white fill-white" />
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-medium min-w-0">
                      <div className="flex items-center gap-3 min-w-0">
                        <TrackThumbnail trackId={track.id} coverVersion={track.coverVersion} />
                        <div className="min-w-0 flex-1">
                          <span
                            className={`block truncate text-sm ${currentTrack?.id === track.id ? 'text-white' : 'text-zinc-200'}`}
                            title={track.title}
                          >
                            {track.title}
                          </span>
                          <span className="block truncate text-xs text-zinc-400 font-normal md:hidden">
                            {track.artist}
                          </span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-zinc-400 text-sm">
                      <span className="block truncate" title={track.artist}>{track.artist}</span>
                    </TableCell>
                    <TableCell
                      className="hidden md:table-cell text-zinc-400 text-sm"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <GenreLinks genres={track.genres} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-zinc-400 text-sm font-mono">{track.bpm ?? "—"}</TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className="text-xs font-mono text-zinc-300">
                        {track.key ?? "—"}
                      </span>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className="text-xs text-zinc-400">
                        {formatDateAdded(track.dateAdded)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className="text-xs font-mono text-zinc-400">
                        {track.duration}
                      </span>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
                        <StatusBadge status={track.status} />
                      </span>
                    </TableCell>
                    <TableCell className="w-12 md:w-auto text-right pr-2 md:pr-4" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger render={
                          <button className="flex items-center justify-center h-8 w-8 text-zinc-500 hover:text-white hover:bg-zinc-800/50 data-[state=open]:bg-zinc-800/50 data-[state=open]:text-white rounded-md transition-colors outline-none cursor-pointer">
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        } />
                        <DropdownMenuContent align="end" className="w-48 bg-zinc-950 border-zinc-800 text-zinc-300 rounded-lg p-1 shadow-2xl">
                          <DropdownMenuItem
                            onClick={() => handleDownloadTrack(track)}
                            disabled={downloadingTrackId === track.id}
                            className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                          >
                            {downloadingTrackId === track.id ? (
                              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            ) : (
                              <Download className="w-4 h-4 mr-2" />
                            )}
                            <span className="text-sm">Download</span>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator className="bg-zinc-800 my-1" />
                          <AddToPlaylistMenu trackId={track.id} />
                          {canUpload && (
                            <>
                              <DropdownMenuSeparator className="bg-zinc-800 my-1" />
                              <DropdownMenuItem
                                onClick={() => handleReanalyzeTrack(track)}
                                disabled={reanalyzingTrackId === track.id}
                                className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                              >
                                {reanalyzingTrackId === track.id ? (
                                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                ) : (
                                  <RefreshCw className="w-4 h-4 mr-2" />
                                )}
                                <span className="text-sm">Reanalyze</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => {
                                  setTrackToEdit(track);
                                  setEditDialogOpen(true);
                                }}
                                className="focus:!bg-zinc-800 focus:!text-white hover:!bg-zinc-800 hover:!text-white cursor-pointer rounded-md py-2"
                              >
                                <Pencil className="w-4 h-4 mr-2" /> <span className="text-sm">Edit Info</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => {
                                  setTrackToDelete(track);
                                  setDeleteDialogOpen(true);
                                }}
                                className="focus:!bg-red-950/50 focus:!text-red-400 hover:!bg-red-950/50 hover:!text-red-400 text-red-500 cursor-pointer rounded-md py-2"
                              >
                                <Trash className="w-4 h-4 mr-2" /> <span className="text-sm">Delete</span>
                              </DropdownMenuItem>
                            </>
                          )}
                          {detail?.canEditTracks && (
                            <>
                              <DropdownMenuSeparator className="bg-zinc-800 my-1" />
                              <DropdownMenuItem
                                onClick={() => handleRemove(track.id)}
                                className="focus:!bg-red-950/50 focus:!text-red-400 hover:!bg-red-950/50 hover:!text-red-400 text-red-500 cursor-pointer rounded-md py-2"
                              >
                                <Trash className="w-4 h-4 mr-2" /> <span className="text-sm">Remove from Playlist</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                    </TableRow>
                  </React.Fragment>
                ))}
                {showInsertionLineAt(tracks.length) && (
                  <TableRow className="border-none hover:bg-transparent pointer-events-none">
                    <TableCell colSpan={10} className="hidden md:table-cell h-0 p-0">
                      <div className="h-[2px] bg-white rounded-full" />
                    </TableCell>
                    <TableCell colSpan={3} className="md:hidden h-0 p-0">
                      <div className="h-[2px] bg-white rounded-full" />
                    </TableCell>
                  </TableRow>
                )}
                {tracksLoading && (
                  <TableRow>
                    <TableCell colSpan={10} className="hidden md:table-cell h-32 text-center text-zinc-500">
                      <div className="flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Loading playlist…
                      </div>
                    </TableCell>
                    <TableCell colSpan={3} className="md:hidden h-32 text-center text-zinc-500">
                      <div className="flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Loading playlist…
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {!tracksLoading && tracks.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={10} className="hidden md:table-cell h-32 text-center text-zinc-500">
                      No tracks in this playlist yet.
                    </TableCell>
                    <TableCell colSpan={3} className="md:hidden h-32 text-center text-zinc-500">
                      No tracks in this playlist yet.
                    </TableCell>
                  </TableRow>
                )}
                {!tracksLoading && hasMoreTracks && (
                  <TableRow ref={loadMoreRef} className="border-none hover:bg-transparent">
                    <TableCell colSpan={10} className="hidden md:table-cell h-16 text-center text-zinc-500">
                      {tracksLoadingMore && (
                        <div className="flex items-center justify-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Loading more…
                        </div>
                      )}
                    </TableCell>
                    <TableCell colSpan={3} className="md:hidden h-16 text-center text-zinc-500">
                      {tracksLoadingMore && (
                        <div className="flex items-center justify-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Loading more…
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          )}
        </div>
      </div>

      {draggingTrackId !== null && (
        <div
          ref={labelRef}
          className="fixed top-0 left-0 z-50 pointer-events-none px-3 py-1.5 rounded-md bg-zinc-800 border border-zinc-700 text-sm text-white shadow-2xl whitespace-nowrap max-w-xs truncate"
        >
          {tracks.find((t) => t.id === draggingTrackId)?.title}
        </div>
      )}

      <TrackEditDialog
        track={trackToEdit}
        open={editDialogOpen}
        onOpenChange={(open) => { setEditDialogOpen(open); if (!open) reload(); }}
      />

      <TrackDeleteDialog
        track={trackToDelete}
        open={deleteDialogOpen}
        onOpenChange={(open) => { setDeleteDialogOpen(open); if (!open) reload(); }}
      />

      {detail && (
        <EditPlaylistDialog
          playlistId={playlistId}
          initialName={detail.name}
          initialIsPublic={detail.isPublic}
          open={editPlaylistOpen}
          onOpenChange={setEditPlaylistOpen}
          onSaved={() => { reload(); refreshPlaylists(); }}
        />
      )}

      {detail && (
        <DeletePlaylistDialog
          playlistId={playlistId}
          playlistName={detail.name}
          open={deletePlaylistOpen}
          onOpenChange={setDeletePlaylistOpen}
        />
      )}

      {detail && (
        <CopyPlaylistDialog
          sourcePlaylistId={playlistId}
          sourceName={detail.name}
          open={copyPlaylistOpen}
          onOpenChange={setCopyPlaylistOpen}
        />
      )}
    </main>
  );
}
