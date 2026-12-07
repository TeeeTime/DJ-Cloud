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
                className="w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors text-zinc-400 hover:bg-zinc-900/50 hover:text-white group"
              >
                <Layers className="w-4 h-4 group-hover:rotate-12 transition-transform" />
                Crate Digger
                <span className="ml-auto text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-gradient-to-r from-fuchsia-500/20 to-cyan-500/20 text-fuchsia-200 border border-fuchsia-500/20">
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
