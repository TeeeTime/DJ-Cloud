package de.djcloud.backend.dig;

import de.djcloud.backend.track.TrackResponse;

/**
 * One Crate Digger card.
 *
 * @param matchedGenre for DIRECT, the playlist genre the track shares; for SIBLING, the sibling
 *                     genre that got it picked; {@code null} for WILDCARD
 * @param viaGenre     for SIBLING only, the playlist genre {@code matchedGenre} is related to
 */
public record DigCardResponse(TrackResponse track, DigTier tier, String matchedGenre, String viaGenre) {
}
