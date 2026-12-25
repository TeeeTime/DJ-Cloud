package de.djcloud.backend.dig;

/** Which recommendation pool a Crate Digger card was drawn from. */
public enum DigTier {
    /** Shares a genre with the playlist. */
    DIRECT,
    /** Carries a genre that co-occurs (on some track) with one of the playlist's genres. */
    SIBLING,
    /** BPM within {@link DigService#BPM_TOLERANCE} of the playlist's average, outside the genre pools above. */
    BPM_MATCH,
    /** Random pick, only once all pools above are exhausted (or the playlist has no genres/BPMs yet). */
    WILDCARD
}
