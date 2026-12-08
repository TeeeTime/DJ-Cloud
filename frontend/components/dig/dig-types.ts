import type { DigTier } from "@/lib/api";
import type { Track } from "@/lib/data";

export type SwipeDirection = "add" | "skip";

/** One card in the deck: the track plus DJ matching metadata, waveform peaks, and snippet start. */
export interface DigItem {
  track: Track;
  tier: DigTier;
  matchedGenre: string | null;
  viaGenre: string | null;
  waveformPeaks: number[] | null;
  /** True when startRatio came from backend energy/drop analysis instead of a random fallback. */
  hasDropDetection: boolean;
  /** Fraction (0..1) of the track length the snippet starts at; kept so undo replays the same spot. */
  startRatio: number;
  playlistAvgBpm: number | null;
  harmonicMatch: boolean;
  matchedKey: string | null;
  remainingCount: number;
}

export const SNIPPET_SECONDS = 30;
