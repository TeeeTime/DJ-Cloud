"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, Library, ListMusic, Disc3, Globe, CloudCheck, Layers } from "lucide-react";
import { usePlayer } from "@/components/providers/player-provider";
import { usePlaylists } from "@/components/providers/playlist-provider";
import { useGenres } from "@/components/providers/genre-provider";
import { useAuth } from "@/components/providers/auth-provider";
import { BrandLogo } from "@/components/layout/brand-logo";
import { ProfileMenu } from "@/components/layout/profile-menu";
import { CreatePlaylistDialog } from "@/components/views/create-playlist-dialog";
import { AuroraText } from "@/components/ui/aurora-text";

/** Crate Digger's accent palette — the sidebar hover sweep below and the "crate" text on its picker page. */
const DIG_AURORA_COLORS = ["#3d0000", "#7a0010", "#c2001f", "#ff2030", "#ffffff", "#ff2030", "#c2001f", "#7a0010"];

/**
 * Lucide's Layers glyph, inlined as a mask source so the icon can be painted with the same
 * animated gradient background (and the exact same `animate-aurora` timeline) as the text next to
 * it, instead of an independent SVG gradient animation that drifted out of sync with it.
 */
const DIG_AURORA_ICON_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/>' +
    '<path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/>' +
    '<path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>' +
    "</svg>"
)}")`;

export function Sidebar({ isMobile = false, onNavigate }: { isMobile?: boolean; onNavigate?: () => void }) {
  const { activeFilter, setActiveFilter } = usePlayer();
  const { playlists, playlistsLoading } = usePlaylists();
  const { genreNames, genresLoading, genreSyncs } = useGenres();
  const { user } = useAuth();
  const pathname = usePathname();

  const canCreatePlaylist = user?.role === 'EDITOR' || user?.role === 'ADMIN';
  // Subscribed playlists show in the sidebar, plus the user's own playlists regardless of
  // subscription state (an owner can unsubscribe from their own playlist server-side without
  // losing access to it — it should still be reachable from their sidebar). The rest of
  // `playlists` (e.g. public ones the user hasn't subscribed to and doesn't own) still exists for
  // the "Add to Playlist" submenu (see add-to-playlist-menu.tsx).
  const sidebarPlaylists = playlists.filter(pl => pl.subscribed || pl.ownerUsername === user?.username);
  return (
    <aside className={`bg-black ambient-surface-sidebar flex-col shrink-0 h-full ${isMobile ? 'w-full flex' : 'w-64 border-r border-zinc-900 hidden md:flex z-20'}`}>
      {/* Brand */}
      <div className="h-20 flex items-center px-6 border-b border-zinc-900">
        <BrandLogo onNavigate={onNavigate} className="h-full w-full" />
      </div>

      {/* Navigation */}
      <div className="flex-1 overflow-y-auto py-6 px-3 flex flex-col gap-8 no-scrollbar">
        
        {/* Main Links */}
        <div className="space-y-1">
          <Link href="/overview" onClick={() => onNavigate?.()}>
            <button 
              className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${pathname === '/overview' ? 'bg-zinc-900 text-white' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-white'}`}
            >
              <LayoutGrid className="w-4 h-4" />
              Overview
            </button>
          </Link>
          <Link href="/library" onClick={() => onNavigate?.()}>
            <button 
              onClick={() => {
                setActiveFilter({ type: 'all', value: 'All Tracks' });
              }}
              className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${pathname === '/library' && activeFilter.type === 'all' ? 'bg-zinc-900 text-white' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-white'}`}
            >
              <Library className="w-4 h-4" />
              All Tracks
            </button>
          </Link>
          <Link href="/playlists" onClick={() => onNavigate?.()}>
            <button
              className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${pathname === '/playlists' ? 'bg-zinc-900 text-white' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-white'}`}
            >
              <Globe className="w-4 h-4" />
              All Playlists
            </button>
          </Link>
          {canCreatePlaylist && (
            <Link href="/dig" onClick={() => onNavigate?.()}>
              <button
                className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors group ${pathname === '/dig' ? 'bg-zinc-900 text-white' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-white'}`}
              >
                <span className="relative inline-flex h-4 w-4 shrink-0">
                  <Layers className="absolute inset-0 h-4 w-4 transition-opacity duration-300 group-hover:opacity-0" />
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 h-4 w-4 opacity-0 transition-opacity duration-300 group-hover:opacity-100 animate-aurora bg-size-[200%_auto]"
                    style={{
                      backgroundImage: `linear-gradient(135deg, ${DIG_AURORA_COLORS.join(", ")}, ${DIG_AURORA_COLORS[0]})`,
                      WebkitMaskImage: DIG_AURORA_ICON_MASK,
                      maskImage: DIG_AURORA_ICON_MASK,
                      WebkitMaskSize: "contain",
                      maskSize: "contain",
                      WebkitMaskRepeat: "no-repeat",
                      maskRepeat: "no-repeat",
                    }}
                  />
                </span>

                <span className="relative inline-block whitespace-nowrap">
                  <span className="transition-opacity duration-300 group-hover:opacity-0">Crate Digger</span>
                  <span aria-hidden="true" className="absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100">
                    <AuroraText className="whitespace-nowrap" colors={DIG_AURORA_COLORS}>Crate Digger</AuroraText>
                  </span>
                </span>

                <span className="ml-auto text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-gradient-to-r from-[#7a0010]/40 to-[#ff2030]/40 text-white border border-[#ff2030]/30">
                  New
                </span>
              </button>
            </Link>
          )}
        </div>

        {/* Playlists */}
        <div>
          <div className="flex items-center justify-between px-3 mb-2">
            <h2 className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">Playlists</h2>
            {canCreatePlaylist && <CreatePlaylistDialog />}
          </div>
          <div className="space-y-0.5">
            {sidebarPlaylists.map(pl => (
              <Link key={pl.id} href={`/playlist/${pl.id}`} onClick={() => onNavigate?.()}>
                <button
                  className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${pathname === `/playlist/${pl.id}` ? 'bg-zinc-900 text-white' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-white'}`}
                >
                  <ListMusic className="w-4 h-4 shrink-0" />
                  <span className="truncate flex-1 text-left">{pl.name}</span>
                  {pl.syncEnabled && <CloudCheck className="w-3.5 h-3.5 shrink-0" />}
                </button>
              </Link>
            ))}
            {playlistsLoading && (
              <div className="px-3 py-2 text-xs text-zinc-600">Loading…</div>
            )}
            {!playlistsLoading && sidebarPlaylists.length === 0 && (
              <div className="px-3 py-2 text-xs text-zinc-600">No playlists yet</div>
            )}
          </div>
        </div>

        {/* Genres */}
        <div>
          <div className="flex items-center justify-between px-3 mb-2">
            <h2 className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">Genres</h2>
          </div>
          <div className="space-y-0.5">
            {genreNames.map(name => {
              const syncEnabled = genreSyncs.find(g => g.name === name)?.syncEnabled ?? false;
              return (
                <Link key={name} href={`/genre/${encodeURIComponent(name)}`} onClick={() => onNavigate?.()}>
                  <button
                    className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors ${pathname === `/genre/${encodeURIComponent(name)}` ? 'bg-zinc-900 text-white' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-white'}`}
                  >
                    <Disc3 className="w-4 h-4 shrink-0" />
                    <span className="truncate flex-1 text-left">{name}</span>
                    {syncEnabled && <CloudCheck className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                </Link>
              );
            })}
            {genresLoading && (
              <div className="px-3 py-2 text-xs text-zinc-600">Loading…</div>
            )}
            {!genresLoading && genreNames.length === 0 && (
              <div className="px-3 py-2 text-xs text-zinc-600">No genres yet</div>
            )}
          </div>
        </div>
      </div>

      {/* User / Session Status */}
      <div className="p-4 border-t border-zinc-900 mt-auto">
        <ProfileMenu />
      </div>
    </aside>
  );
}
