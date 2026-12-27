"use client";

import React, { useState, useEffect } from "react";
import { PlayerProvider, usePlayer } from "./player-provider";
import { PlaylistProvider } from "./playlist-provider";
import { GenreProvider } from "./genre-provider";
import { BottomPlayer } from "@/components/layout/bottom-player";
import { AmbientBackground } from "@/components/layout/ambient-background";
import { colorThemes } from "@/lib/data";

function PlayerLayout({ children }: { children: React.ReactNode }) {
  const [raveMode, setRaveMode] = useState(false);
  const { themeIndex, ambientMode, currentTrack } = usePlayer();
  const isAmbientActive = ambientMode && !!currentTrack;

  // Easter Egg 1: Konami Code
  useEffect(() => {
    const konamiCode = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
    let konamiIndex = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === konamiCode[konamiIndex]) {
        konamiIndex++;
        if (konamiIndex === konamiCode.length) {
          setRaveMode(prev => !prev);
          konamiIndex = 0;
        }
      } else {
        konamiIndex = 0;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div 
      className={`flex flex-col h-dvh overflow-hidden transition-all duration-1000 relative ${raveMode ? 'rave-active' : ''} ${isAmbientActive ? 'ambient-active' : ''}`}
      style={{ filter: !raveMode ? colorThemes[themeIndex].filter : undefined }}
    >
      <AmbientBackground />
      {/* EASTER EGG & AMBIENT MODE CSS */}
      <style dangerouslySetInnerHTML={{__html: `
        @keyframes rave {
          0% { filter: hue-rotate(0deg) saturate(250%) contrast(120%); }
          100% { filter: hue-rotate(360deg) saturate(250%) contrast(120%); }
        }
        .rave-active {
          animation: rave 1.5s linear infinite;
        }

        /* Ambient Mode surface transitions */
        .ambient-surface-page,
        .ambient-surface-sidebar,
        .ambient-surface-player,
        .ambient-surface-header,
        .ambient-surface-main,
        .ambient-surface-card {
          transition: background-color 700ms ease, border-color 700ms ease;
        }

        /* When ambient mode is active, make surfaces translucent to reveal the ambient glow.
           Deliberately no backdrop-filter here: the backdrop is the constantly-moving ambient
           layer, so every blurred surface would have to be re-blurred on every frame — and
           since that layer is already heavily blurred, blurring it again changes almost nothing
           visually. Nothing scrolls underneath these surfaces either (each view's scroll
           container is a sibling of its header, not behind it).

           Every surface's darkness is the same base alpha plus one shared boost term
           (--ambient-text-boost, 0..1 — set in ambient-background.tsx from the current ambient
           image's actual brightness), instead of each panel having its own unrelated hand-tuned
           number: a bright cover darkens all of them together by the same amount, on top of
           whatever contrast each surface already needed at its base. */
        .ambient-active .ambient-surface-page {
          background-color: transparent !important;
        }
        .ambient-active .ambient-surface-sidebar {
          background-color: rgba(0, 0, 0, calc(0.55 + var(--ambient-text-boost, 0) * 0.25)) !important;
          backdrop-filter: none !important;
          border-color: rgba(39, 39, 42, 0.5) !important;
        }
        .ambient-active .ambient-surface-player {
          background-color: rgba(0, 0, 0, calc(0.75 + var(--ambient-text-boost, 0) * 0.25)) !important;
          backdrop-filter: none !important;
          border-color: rgba(39, 39, 42, 0.6) !important;
        }
        .ambient-active .ambient-surface-header {
          background-color: rgba(0, 0, 0, calc(0.35 + var(--ambient-text-boost, 0) * 0.25)) !important;
          backdrop-filter: none !important;
          border-color: rgba(39, 39, 42, 0.5) !important;
        }
        .ambient-active .ambient-surface-main {
          background-color: transparent !important;
        }
        .ambient-active .ambient-surface-card {
          background-color: rgba(0, 0, 0, calc(0.35 + var(--ambient-text-boost, 0) * 0.25)) !important;
          backdrop-filter: none !important;
          border-color: rgba(39, 39, 42, 0.45) !important;
        }
        .ambient-active [data-slot="card"] {
          background-color: rgba(0, 0, 0, calc(0.35 + var(--ambient-text-boost, 0) * 0.25)) !important;
          backdrop-filter: none !important;
          transition: background-color 700ms ease;
        }

        /* Muted/secondary text (zinc-400/500/600, used all over the app for labels, captions,
           and empty-state copy) brightens toward white as the ambient image gets lighter, so it
           stays readable over a bright cover instead of only ever being tuned for dark ones.
           Scoped to .ambient-active so it's a no-op with ambient mode off. */
        .ambient-active .text-zinc-400 {
          color: color-mix(in srgb, #a1a1aa, white calc(var(--ambient-text-boost, 0) * 55%)) !important;
        }
        .ambient-active .text-zinc-500 {
          color: color-mix(in srgb, #71717a, white calc(var(--ambient-text-boost, 0) * 65%)) !important;
        }
        .ambient-active .text-zinc-600 {
          color: color-mix(in srgb, #52525b, white calc(var(--ambient-text-boost, 0) * 75%)) !important;
        }

        /* Outline-only pills (e.g. the playlist Solo/Collaborative badge) vanish over a bright
           cover, so in ambient mode they take the same solid look as the genre badges
           (text-zinc-300 / border-zinc-700 / bg-zinc-800). Declared after the text-zinc rules
           above so it wins over their equal-specificity color. */
        .ambient-active .ambient-badge {
          color: #d4d4d8 !important;
          border-color: #3f3f46 !important;
          background-color: #27272a !important;
        }
      `}} />
      
      {children}
      
      <BottomPlayer />
    </div>
  );
}

export function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <PlayerProvider>
      <PlaylistProvider>
        <GenreProvider>
          <PlayerLayout>
            {children}
          </PlayerLayout>
        </GenreProvider>
      </PlaylistProvider>
    </PlayerProvider>
  );
}
