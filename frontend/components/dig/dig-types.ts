import type { DigTier } from "@/lib/api";
import type { Track } from "@/lib/data";

export type SwipeDirection = "add" | "skip";

/** One card in the deck: the track plus why it was recommended and where its snippet starts. */
export interface DigItem {
  track: Track;
  tier: DigTier;
  matchedGenre: string | null;
  viaGenre: string | null;
  /** Fraction (0..1) of the track length the snippet starts at; kept so undo replays the same spot. */
  startRatio: number;
}

export const SNIPPET_SECONDS = 30;
