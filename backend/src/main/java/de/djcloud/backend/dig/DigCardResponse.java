package de.djcloud.backend.dig;

import java.util.List;

import de.djcloud.backend.track.TrackResponse;

/**
 * One Crate Digger card.
 *
 * @param matchedGenre    for DIRECT, the playlist genre the track shares; for SIBLING, the sibling
 *                        genre that got it picked; {@code null} for WILDCARD
 * @param viaGenre        for SIBLING only, the playlist genre {@code matchedGenre} is related to
 * @param waveformPeaks   96 normalized bar heights (0..100), or {@code null} when unavailable
 * @param dropStartRatio  estimated drop/high-energy snippet start fraction (0..1), or {@code null}
 * @param playlistAvgBpm  median BPM of the target playlist (for delta display), or {@code null}
 * @param harmonicMatch   true when the track's Camelot key mixes harmonically with the playlist
 * @param matchedKey      canonical Camelot key in the playlist that this track mixes with, or {@code null}
 * @param remainingCount  total unswiped READY candidates matching the active filters (including this card)
 */
public record DigCardResponse(
        TrackResponse track,
        DigTier tier,
        String matchedGenre,
        String viaGenre,
        List<Integer> waveformPeaks,
        Double dropStartRatio,
        Integer playlistAvgBpm,
        boolean harmonicMatch,
        String matchedKey,
        long remainingCount) {

    public DigCardResponse withWaveform(List<Integer> peaks, Double dropStart) {
        return new DigCardResponse(track, tier, matchedGenre, viaGenre, peaks, dropStart,
                playlistAvgBpm, harmonicMatch, matchedKey, remainingCount);
    }
}
