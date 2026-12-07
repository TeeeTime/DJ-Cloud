"use client";

import React from "react";
import { Volume, Volume1, Volume2, VolumeX } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { usePlayer } from "@/components/providers/player-provider";
import { cn } from "@/lib/utils";

/** Mute button + slider for the shared player volume; the mouse wheel over it nudges by 5. */
export function VolumeControl({ className, iconClassName }: { className?: string; iconClassName?: string }) {
  const { volume, setVolume, toggleMute } = usePlayer();
  const Icon = volume === 0 ? VolumeX : volume < 33 ? Volume : volume < 66 ? Volume1 : Volume2;

  return (
    <div
      className={cn("flex items-center gap-2 md:gap-3 group", className)}
      onWheel={e => setVolume(volume + (e.deltaY > 0 ? -5 : 5))}
    >
      <button
        type="button"
        onClick={toggleMute}
        aria-label={volume === 0 ? "Unmute" : "Mute"}
        title={volume === 0 ? "Unmute" : "Mute"}
        className="shrink-0 cursor-pointer"
      >
        <Icon className={cn("w-4 h-4 text-zinc-500 group-hover:text-zinc-400 transition-colors", iconClassName)} />
      </button>
      <Slider
        value={[volume]}
        max={100}
        step={1}
        aria-label="Volume"
        onValueChange={val => {
          const next = Array.isArray(val) ? val[0] : val;
          if (typeof next === "number") setVolume(next);
        }}
        className="w-full"
      />
    </div>
  );
}
