package de.djcloud.backend.dig;

/** Which recommendation pool a Crate Digger card was drawn from. */
public enum DigTier {
    /** Shares a genre with the playlist. */
    DIRECT,
    /** Carries a genre that co-occurs (on some track) with one of the playlist's genres. */
    SIBLING,
    /** Random pick, only once both pools above are exhausted (or the playlist has no genres yet). */
    WILDCARD
}
