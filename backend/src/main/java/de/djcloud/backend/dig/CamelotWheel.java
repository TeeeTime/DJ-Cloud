package de.djcloud.backend.dig;

import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * Camelot Wheel harmonic compatibility helper (1A..12A, 1B..12B).
 *
 * <p>Standard DJ harmonic transitions are: same key (EXACT), ±1 around the wheel with the same
 * letter (ADJACENT), and same number swapping A↔B (RELATIVE).
 */
final class CamelotWheel {

    record CamelotKey(int number, char letter) {
        String canonical() {
            return number + String.valueOf(letter);
        }
    }

    enum MatchKind {
        EXACT(3),
        ADJACENT(2),
        RELATIVE(1);

        final int rank;

        MatchKind(int rank) {
            this.rank = rank;
        }
    }

    record HarmonicMatch(String playlistKey, MatchKind kind) {
    }

    private CamelotWheel() {
    }

    static Optional<CamelotKey> parse(String raw) {
        if (raw == null) {
            return Optional.empty();
        }
        String s = raw.trim().toUpperCase(Locale.ROOT);
        if (s.length() < 2 || s.length() > 3) {
            return Optional.empty();
        }
        char letter = s.charAt(s.length() - 1);
        if (letter != 'A' && letter != 'B') {
            return Optional.empty();
        }
        try {
            int number = Integer.parseInt(s.substring(0, s.length() - 1));
            if (number < 1 || number > 12) {
                return Optional.empty();
            }
            return Optional.of(new CamelotKey(number, letter));
        } catch (NumberFormatException ex) {
            return Optional.empty();
        }
    }

    static Optional<MatchKind> compare(CamelotKey a, CamelotKey b) {
        if (a.number == b.number && a.letter == b.letter) {
            return Optional.of(MatchKind.EXACT);
        }
        if (a.number == b.number) {
            return Optional.of(MatchKind.RELATIVE);
        }
        if (a.letter == b.letter) {
            int diff = Math.abs(a.number - b.number);
            if (diff == 1 || diff == 11) {
                return Optional.of(MatchKind.ADJACENT);
            }
        }
        return Optional.empty();
    }

    static Optional<HarmonicMatch> matchAgainst(String candidateKey, Collection<String> playlistKeys) {
        Optional<CamelotKey> parsedCandidate = parse(candidateKey);
        if (parsedCandidate.isEmpty() || playlistKeys == null || playlistKeys.isEmpty()) {
            return Optional.empty();
        }

        HarmonicMatch best = null;
        for (String pk : playlistKeys) {
            Optional<CamelotKey> parsedPlaylist = parse(pk);
            if (parsedPlaylist.isEmpty()) {
                continue;
            }
            Optional<MatchKind> kind = compare(parsedCandidate.get(), parsedPlaylist.get());
            if (kind.isPresent() && (best == null || kind.get().rank > best.kind().rank)) {
                best = new HarmonicMatch(parsedPlaylist.get().canonical(), kind.get());
            }
        }
        return Optional.ofNullable(best);
    }

    /**
     * All canonical Camelot key strings (e.g. {@code "8A"}, {@code "7A"}, {@code "9A"}, {@code "8B"})
     * that mix harmonically with at least one key in {@code playlistKeys}.
     */
    static Set<String> compatibleKeys(Collection<String> playlistKeys) {
        Set<String> result = new LinkedHashSet<>();
        if (playlistKeys == null) {
            return result;
        }
        for (String pk : playlistKeys) {
            parse(pk).ifPresent(key -> {
                int prev = key.number == 1 ? 12 : key.number - 1;
                int next = key.number == 12 ? 1 : key.number + 1;
                char opposite = key.letter == 'A' ? 'B' : 'A';
                result.add(key.canonical());
                result.add(prev + String.valueOf(key.letter));
                result.add(next + String.valueOf(key.letter));
                result.add(key.number + String.valueOf(opposite));
            });
        }
        return result;
    }
}
