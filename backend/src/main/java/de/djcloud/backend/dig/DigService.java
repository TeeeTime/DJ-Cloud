package de.djcloud.backend.dig;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ThreadLocalRandom;

import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import de.djcloud.backend.auth.AppUserDetails;
import de.djcloud.backend.genre.Genre;
import de.djcloud.backend.genre.GenreRepository;
import de.djcloud.backend.playlist.Playlist;
import de.djcloud.backend.playlist.PlaylistService;
import de.djcloud.backend.playlist.PlaylistTrack;
import de.djcloud.backend.playlist.PlaylistTrackRepository;
import de.djcloud.backend.track.Track;
import de.djcloud.backend.track.TrackRepository;
import de.djcloud.backend.track.TrackResponse;
import de.djcloud.backend.track.TrackStatus;
import de.djcloud.backend.track.WaveformAnalyzer;
import de.djcloud.backend.user.User;
import de.djcloud.backend.user.UserRepository;
import jakarta.persistence.criteria.Join;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Root;
import jakarta.persistence.criteria.Subquery;
import lombok.RequiredArgsConstructor;

/**
 * Crate Digger recommendations. Stateless: the playlist's genres, siblings, BPM profile, and
 * Camelot keys are recomputed on every call, so adding a track immediately adapts the next card.
 *
 * <p>Pools, all excluding tracks already in the playlist, tracks the caller declined for this
 * playlist, tracks that aren't playable yet, and ids the client already has queued:
 * <ol>
 * <li>DIRECT: tracks sharing a genre with the playlist.</li>
 * <li>SIBLING: tracks carrying a genre that appears, on some track, next to one of the playlist's
 * genres (and NOT already carrying one of the playlist's own genres).</li>
 * <li>WILDCARD: anything, only once both pools above are empty.</li>
 * </ol>
 * Within each tier, a small random sample of candidates is scored by BPM proximity and Camelot
 * harmonic compatibility so picks feel DJ-curated while staying varied.
 */
@Service
@RequiredArgsConstructor
public class DigService {

    static final double DIRECT_WEIGHT = 0.7;
    static final int BPM_MATCH_TOLERANCE = 8;
    private static final int SAMPLE_SIZE = 8;

    private final PlaylistService playlistService;
    private final PlaylistTrackRepository playlistTrackRepository;
    private final TrackRepository trackRepository;
    private final GenreRepository genreRepository;
    private final TrackDeclineRepository trackDeclineRepository;
    private final UserRepository userRepository;

    @Transactional(readOnly = true)
    public Optional<DigCardResponse> next(Long playlistId, Collection<Long> excludeIds, AppUserDetails caller) {
        return next(playlistId, excludeIds, false, false, caller);
    }

    @Transactional(readOnly = true)
    public Optional<DigCardResponse> next(Long playlistId, Collection<Long> excludeIds,
            boolean bpmMatch, boolean harmonic, AppUserDetails caller) {
        playlistService.findEditableOrThrow(playlistId, caller);

        Map<Long, String> playlistGenres = new HashMap<>();
        for (Genre genre : genreRepository.findInPlaylist(playlistId)) {
            playlistGenres.put(genre.getId(), genre.getName());
        }

        // Playlist BPM median & Camelot key set for DJ-smart scoring and optional filters.
        List<Integer> bpms = new ArrayList<>();
        Set<String> playlistKeys = new LinkedHashSet<>();
        for (Object[] row : playlistTrackRepository.findTrackBpmAndKeyByPlaylistId(playlistId)) {
            Integer bpm = (Integer) row[0];
            String key = (String) row[1];
            if (bpm != null && bpm > 0) {
                bpms.add(bpm);
            }
            if (key != null && !key.isBlank()) {
                CamelotWheel.parse(key).ifPresent(k -> playlistKeys.add(k.canonical()));
            }
        }
        Integer playlistAvgBpm = medianBpm(bpms);
        Set<String> harmonicKeys = CamelotWheel.compatibleKeys(playlistKeys);

        // sibling genre id -> sibling name, and sibling id -> the playlist genre names it co-occurs with
        Map<Long, String> siblingNames = new HashMap<>();
        Map<Long, Set<String>> siblingParents = new HashMap<>();
        if (!playlistGenres.isEmpty()) {
            for (Object[] row : genreRepository.findSiblingPairs(playlistGenres.keySet())) {
                Long siblingId = (Long) row[0];
                siblingNames.put(siblingId, (String) row[1]);
                siblingParents.computeIfAbsent(siblingId, id -> new TreeSet<>(String.CASE_INSENSITIVE_ORDER))
                        .add((String) row[2]);
            }
        }

        Specification<Track> base = baseSpec(playlistId, caller.getId(), excludeIds);
        if (bpmMatch && playlistAvgBpm != null) {
            base = base.and(inBpmRange(playlistAvgBpm, BPM_MATCH_TOLERANCE));
        }
        if (harmonic && !harmonicKeys.isEmpty()) {
            base = base.and(inAnyKey(harmonicKeys));
        }

        long remainingCount = trackRepository.count(base);
        if (remainingCount == 0) {
            return Optional.empty();
        }

        Specification<Track> direct = playlistGenres.isEmpty() ? null : base.and(inAnyGenre(playlistGenres.keySet()));
        // Exclude tracks that already share a playlist genre so they are always categorized as DIRECT, never SIBLING.
        Specification<Track> sibling = siblingNames.isEmpty() ? null
                : base.and(inAnyGenre(siblingNames.keySet())).and(notInAnyGenre(playlistGenres.keySet()));

        // Roll which of DIRECT/SIBLING to try first; fall back to the other, then to WILDCARD.
        boolean directFirst = ThreadLocalRandom.current().nextDouble() < DIRECT_WEIGHT;
        Map<DigTier, Specification<Track>> order = new LinkedHashMap<>();
        if (directFirst) {
            putIfPresent(order, DigTier.DIRECT, direct);
            putIfPresent(order, DigTier.SIBLING, sibling);
        } else {
            putIfPresent(order, DigTier.SIBLING, sibling);
            putIfPresent(order, DigTier.DIRECT, direct);
        }
        order.put(DigTier.WILDCARD, base);

        for (Map.Entry<DigTier, Specification<Track>> entry : order.entrySet()) {
            Optional<Track> pick = weightedPick(entry.getValue(), playlistAvgBpm, playlistKeys);
            if (pick.isPresent()) {
                return Optional.of(toCard(pick.get(), entry.getKey(), playlistGenres, siblingNames, siblingParents,
                        playlistAvgBpm, playlistKeys, remainingCount));
            }
        }
        return Optional.empty();
    }

    /** The playlist's genre names, for the client's "new genre unlocked" detection. */
    @Transactional(readOnly = true)
    public List<String> genres(Long playlistId, AppUserDetails caller) {
        playlistService.findEditableOrThrow(playlistId, caller);
        return genreRepository.findInPlaylist(playlistId).stream()
                .map(Genre::getName)
                .sorted(String.CASE_INSENSITIVE_ORDER)
                .toList();
    }

    @Transactional
    public void decline(Long playlistId, Long trackId, AppUserDetails caller) {
        Playlist playlist = playlistService.findEditableOrThrow(playlistId, caller);
        if (trackDeclineRepository.existsByPlaylistIdAndUserIdAndTrackId(playlistId, caller.getId(), trackId)) {
            return;
        }
        Track track = trackRepository.findById(trackId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Track not found"));
        User user = userRepository.findById(caller.getId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "User not found"));

        TrackDecline decline = new TrackDecline();
        decline.setPlaylist(playlist);
        decline.setUser(user);
        decline.setTrack(track);
        decline.setDeclinedAt(Instant.now());
        trackDeclineRepository.save(decline);
    }

    @Transactional
    public void undoDecline(Long playlistId, Long trackId, AppUserDetails caller) {
        playlistService.findEditableOrThrow(playlistId, caller);
        trackDeclineRepository.deleteByPlaylistIdAndUserIdAndTrackId(playlistId, caller.getId(), trackId);
    }

    @Transactional
    public void restart(Long playlistId, AppUserDetails caller) {
        playlistService.findEditableOrThrow(playlistId, caller);
        trackDeclineRepository.deleteByPlaylistIdAndUserId(playlistId, caller.getId());
    }

    private Optional<Track> weightedPick(Specification<Track> spec, Integer playlistAvgBpm, Set<String> playlistKeys) {
        long count = trackRepository.count(spec);
        if (count == 0) {
            return Optional.empty();
        }
        if (count == 1) {
            return trackRepository.findAll(spec, PageRequest.of(0, 1, Sort.by("id"))).stream().findFirst();
        }

        boolean hasProfile = playlistAvgBpm != null || !playlistKeys.isEmpty();
        if (!hasProfile) {
            int offset = (int) ThreadLocalRandom.current().nextLong(count);
            return trackRepository.findAll(spec, PageRequest.of(offset, 1, Sort.by("id"))).stream().findFirst();
        }

        // Sample up to SAMPLE_SIZE distinct candidates from the tier and draw with DJ-relevance weights.
        List<Track> sample;
        if (count <= SAMPLE_SIZE) {
            sample = trackRepository.findAll(spec, PageRequest.of(0, (int) count, Sort.by("id"))).getContent();
        } else {
            Set<Integer> offsets = new HashSet<>();
            ThreadLocalRandom rng = ThreadLocalRandom.current();
            while (offsets.size() < SAMPLE_SIZE) {
                offsets.add((int) rng.nextLong(count));
            }
            sample = new ArrayList<>(SAMPLE_SIZE);
            for (int offset : offsets) {
                trackRepository.findAll(spec, PageRequest.of(offset, 1, Sort.by("id"))).stream()
                        .findFirst()
                        .ifPresent(sample::add);
            }
        }
        if (sample.isEmpty()) {
            return Optional.empty();
        }

        double[] weights = new double[sample.size()];
        double totalWeight = 0;
        for (int i = 0; i < sample.size(); i++) {
            double w = candidateWeight(sample.get(i), playlistAvgBpm, playlistKeys);
            weights[i] = w;
            totalWeight += w;
        }
        double roll = ThreadLocalRandom.current().nextDouble(totalWeight);
        double acc = 0;
        for (int i = 0; i < sample.size(); i++) {
            acc += weights[i];
            if (roll <= acc) {
                return Optional.of(sample.get(i));
            }
        }
        return Optional.of(sample.get(sample.size() - 1));
    }

    static double candidateWeight(Track track, Integer playlistAvgBpm, Set<String> playlistKeys) {
        double weight = 1.0;
        if (playlistAvgBpm != null && track.getBpm() > 0) {
            int diff = effectiveBpmDiff(track.getBpm(), playlistAvgBpm);
            if (diff <= 4) {
                weight *= 3.2;
            } else if (diff <= BPM_MATCH_TOLERANCE) {
                weight *= 2.2;
            } else if (diff <= 14) {
                weight *= 1.3;
            } else if (diff > 25) {
                weight *= 0.45;
            }
        }
        if (!playlistKeys.isEmpty() && CamelotWheel.matchAgainst(track.getKey(), playlistKeys).isPresent()) {
            weight *= 1.9;
        }
        return weight;
    }

    /** Smallest BPM distance considering direct tempo as well as half-time / double-time mixing. */
    static int effectiveBpmDiff(int trackBpm, int targetBpm) {
        int direct = Math.abs(trackBpm - targetBpm);
        int half = Math.abs(trackBpm * 2 - targetBpm);
        int dbl = Math.abs(trackBpm - targetBpm * 2);
        return Math.min(direct, Math.min(half, dbl));
    }

    private static Integer medianBpm(List<Integer> bpms) {
        if (bpms.isEmpty()) {
            return null;
        }
        Collections.sort(bpms);
        int mid = bpms.size() / 2;
        if (bpms.size() % 2 == 1) {
            return bpms.get(mid);
        }
        return (int) Math.round((bpms.get(mid - 1) + bpms.get(mid)) / 2.0);
    }

    private static DigCardResponse toCard(Track track, DigTier tier, Map<Long, String> playlistGenres,
            Map<Long, String> siblingNames, Map<Long, Set<String>> siblingParents,
            Integer playlistAvgBpm, Set<String> playlistKeys, long remainingCount) {
        String matched = null;
        String via = null;
        if (tier == DigTier.DIRECT) {
            matched = track.getGenres().stream()
                    .filter(g -> playlistGenres.containsKey(g.getId()))
                    .map(Genre::getName)
                    .min(String.CASE_INSENSITIVE_ORDER)
                    .orElse(null);
        } else if (tier == DigTier.SIBLING) {
            Genre sibling = track.getGenres().stream()
                    .filter(g -> siblingNames.containsKey(g.getId()))
                    .min(Comparator.comparing(Genre::getName, String.CASE_INSENSITIVE_ORDER))
                    .orElse(null);
            if (sibling != null) {
                matched = sibling.getName();
                via = siblingParents.get(sibling.getId()).iterator().next();
            }
        }

        Optional<CamelotWheel.HarmonicMatch> harmonic = CamelotWheel.matchAgainst(track.getKey(), playlistKeys);
        List<Integer> peaks = WaveformAnalyzer.decodePeaks(track.getWaveformPeaks());

        return new DigCardResponse(
                TrackResponse.fromEntity(track),
                tier,
                matched,
                via,
                peaks,
                track.getDropStartRatio(),
                playlistAvgBpm,
                harmonic.isPresent(),
                harmonic.map(CamelotWheel.HarmonicMatch::playlistKey).orElse(null),
                remainingCount);
    }

    private static void putIfPresent(Map<DigTier, Specification<Track>> order, DigTier tier,
            Specification<Track> spec) {
        if (spec != null) {
            order.put(tier, spec);
        }
    }

    /**
     * Only subqueries, never joins on the root, so no row multiplication: {@code count} and the
     * offset pick both see each track exactly once.
     */
    private static Specification<Track> baseSpec(Long playlistId, Long userId, Collection<Long> excludeIds) {
        return (root, query, cb) -> {
            Subquery<Long> inPlaylist = query.subquery(Long.class);
            Root<PlaylistTrack> pt = inPlaylist.from(PlaylistTrack.class);
            inPlaylist.select(pt.get("track").get("id"))
                    .where(cb.equal(pt.get("playlist").get("id"), playlistId));

            Subquery<Long> declined = query.subquery(Long.class);
            Root<TrackDecline> td = declined.from(TrackDecline.class);
            declined.select(td.get("track").get("id"))
                    .where(cb.equal(td.get("playlist").get("id"), playlistId),
                            cb.equal(td.get("user").get("id"), userId));

            var predicate = cb.and(
                    cb.equal(root.get("status"), TrackStatus.READY),
                    cb.not(root.get("id").in(inPlaylist)),
                    cb.not(root.get("id").in(declined)));
            if (excludeIds != null && !excludeIds.isEmpty()) {
                predicate = cb.and(predicate, cb.not(root.get("id").in(excludeIds)));
            }
            return predicate;
        };
    }

    private static Specification<Track> inAnyGenre(Collection<Long> genreIds) {
        return (root, query, cb) -> {
            Subquery<Long> tagged = query.subquery(Long.class);
            Root<Track> t = tagged.from(Track.class);
            Join<Track, Genre> g = t.join("genres");
            tagged.select(t.get("id")).where(g.get("id").in(genreIds));
            return root.get("id").in(tagged);
        };
    }

    private static Specification<Track> notInAnyGenre(Collection<Long> genreIds) {
        return (root, query, cb) -> {
            Subquery<Long> tagged = query.subquery(Long.class);
            Root<Track> t = tagged.from(Track.class);
            Join<Track, Genre> g = t.join("genres");
            tagged.select(t.get("id")).where(g.get("id").in(genreIds));
            return cb.not(root.get("id").in(tagged));
        };
    }

    /** Matches direct BPM within tolerance, plus half-time and double-time equivalents. */
    private static Specification<Track> inBpmRange(int targetBpm, int tolerance) {
        return (root, query, cb) -> {
            Predicate direct = cb.between(root.get("bpm"), Math.max(1, targetBpm - tolerance), targetBpm + tolerance);
            int halfTarget = Math.round(targetBpm / 2.0f);
            int halfTol = Math.max(2, tolerance / 2);
            Predicate halfTime = cb.between(root.get("bpm"), Math.max(1, halfTarget - halfTol), halfTarget + halfTol);
            int doubleTarget = targetBpm * 2;
            Predicate doubleTime = cb.between(root.get("bpm"), Math.max(1, doubleTarget - tolerance),
                    doubleTarget + tolerance);
            return cb.and(cb.greaterThan(root.get("bpm"), 0), cb.or(direct, halfTime, doubleTime));
        };
    }

    private static Specification<Track> inAnyKey(Collection<String> keys) {
        return (root, query, cb) -> cb.upper(root.get("key")).in(keys);
    }
}
