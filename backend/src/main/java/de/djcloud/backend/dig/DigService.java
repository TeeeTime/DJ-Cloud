package de.djcloud.backend.dig;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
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
import de.djcloud.backend.user.User;
import de.djcloud.backend.user.UserRepository;
import jakarta.persistence.criteria.Join;
import jakarta.persistence.criteria.Root;
import jakarta.persistence.criteria.Subquery;
import lombok.RequiredArgsConstructor;

/**
 * Crate Digger recommendations. Stateless: the playlist's genres and their siblings are recomputed
 * on every call, so adding a track with a new genre widens the pool on the very next card.
 *
 * <p>Pools, all excluding tracks already in the playlist, tracks the caller declined for this
 * playlist, tracks that aren't playable yet, and ids the client already has queued:
 * <ol>
 * <li>DIRECT: tracks sharing a genre with the playlist.</li>
 * <li>SIBLING: tracks carrying a genre that appears, on some track, next to one of the playlist's
 * genres (but isn't one itself).</li>
 * <li>BPM_MATCH: tracks within {@link #BPM_TOLERANCE} BPM of the playlist's average, outside the
 * genre pools above (so a track that matches both a genre and the tempo is counted once, as the
 * more specific genre tier).</li>
 * <li>WILDCARD: anything, only once all pools above are empty.</li>
 * </ol>
 * While multiple pools have tracks left, a card comes from each with a probability proportional to
 * {@link #TIER_WEIGHT}, so the deck doesn't stay in one style.
 */
@Service
@RequiredArgsConstructor
public class DigService {

    /** Relative odds a card comes from each tier when more than one still has tracks left. */
    static final Map<DigTier, Double> TIER_WEIGHT = Map.of(
            DigTier.DIRECT, 0.55,
            DigTier.SIBLING, 0.25,
            DigTier.BPM_MATCH, 0.20);

    /** How close (in BPM) to the playlist's average a track must be to count as a BPM_MATCH. */
    static final int BPM_TOLERANCE = 4;

    private final PlaylistService playlistService;
    private final TrackRepository trackRepository;
    private final GenreRepository genreRepository;
    private final TrackDeclineRepository trackDeclineRepository;
    private final PlaylistTrackRepository playlistTrackRepository;
    private final UserRepository userRepository;

    @Transactional(readOnly = true)
    public Optional<DigCardResponse> next(Long playlistId, Collection<Long> excludeIds, AppUserDetails caller) {
        playlistService.findEditableOrThrow(playlistId, caller);

        Map<Long, String> playlistGenres = new HashMap<>();
        for (Genre genre : genreRepository.findInPlaylist(playlistId)) {
            playlistGenres.put(genre.getId(), genre.getName());
        }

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
        Specification<Track> direct = playlistGenres.isEmpty() ? null : base.and(inAnyGenre(playlistGenres.keySet()));
        Specification<Track> sibling = siblingNames.isEmpty() ? null : base.and(inAnyGenre(siblingNames.keySet()));

        Double averageBpm = playlistTrackRepository.findAverageBpm(playlistId);
        Specification<Track> bpmMatch = null;
        if (averageBpm != null) {
            bpmMatch = base.and(bpmWithin((int) Math.round(averageBpm), BPM_TOLERANCE));
            Set<Long> genreMatchIds = new HashSet<>(playlistGenres.keySet());
            genreMatchIds.addAll(siblingNames.keySet());
            if (!genreMatchIds.isEmpty()) {
                bpmMatch = bpmMatch.and(Specification.not(inAnyGenre(genreMatchIds)));
            }
        }

        Map<DigTier, Specification<Track>> candidates = new LinkedHashMap<>();
        putIfPresent(candidates, DigTier.DIRECT, direct);
        putIfPresent(candidates, DigTier.SIBLING, sibling);
        putIfPresent(candidates, DigTier.BPM_MATCH, bpmMatch);

        for (DigTier tier : weightedOrder(candidates.keySet())) {
            Optional<Track> pick = randomPick(candidates.get(tier));
            if (pick.isPresent()) {
                return Optional.of(toCard(pick.get(), tier, playlistGenres, siblingNames, siblingParents));
            }
        }
        return randomPick(base).map(track -> toCard(track, DigTier.WILDCARD, playlistGenres, siblingNames, siblingParents));
    }

    /** Weighted shuffle without replacement, by {@link #TIER_WEIGHT}: higher weight, more likely first. */
    private static List<DigTier> weightedOrder(Set<DigTier> tiers) {
        List<DigTier> remaining = new ArrayList<>(tiers);
        List<DigTier> order = new ArrayList<>(remaining.size());
        while (!remaining.isEmpty()) {
            double total = remaining.stream().mapToDouble(TIER_WEIGHT::get).sum();
            double roll = ThreadLocalRandom.current().nextDouble() * total;
            double cumulative = 0;
            DigTier chosen = remaining.get(remaining.size() - 1);
            for (DigTier tier : remaining) {
                cumulative += TIER_WEIGHT.get(tier);
                if (roll < cumulative) {
                    chosen = tier;
                    break;
                }
            }
            remaining.remove(chosen);
            order.add(chosen);
        }
        return order;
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

    private Optional<Track> randomPick(Specification<Track> spec) {
        long count = trackRepository.count(spec);
        if (count == 0) {
            return Optional.empty();
        }
        int offset = (int) ThreadLocalRandom.current().nextLong(count);
        // size-1 pages, so the page index is the row offset; sorted by id so the offset is stable
        return trackRepository.findAll(spec, PageRequest.of(offset, 1, Sort.by("id"))).stream().findFirst();
    }

    private static DigCardResponse toCard(Track track, DigTier tier, Map<Long, String> playlistGenres,
            Map<Long, String> siblingNames, Map<Long, Set<String>> siblingParents) {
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
        return new DigCardResponse(TrackResponse.fromEntity(track), tier, matched, via);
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

    private static Specification<Track> bpmWithin(int center, int tolerance) {
        return (root, query, cb) -> cb.and(
                cb.greaterThan(root.get("bpm"), 0),
                cb.between(root.get("bpm"), center - tolerance, center + tolerance));
    }
}
