package de.djcloud.backend.dig;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import de.djcloud.backend.auth.AppUserDetails;
import de.djcloud.backend.genre.Genre;
import de.djcloud.backend.genre.GenreRepository;
import de.djcloud.backend.playlist.AddTrackRequest;
import de.djcloud.backend.playlist.Playlist;
import de.djcloud.backend.playlist.PlaylistRepository;
import de.djcloud.backend.playlist.PlaylistService;
import de.djcloud.backend.track.Track;
import de.djcloud.backend.track.TrackRepository;
import de.djcloud.backend.track.TrackStatus;
import de.djcloud.backend.user.Role;
import de.djcloud.backend.user.User;
import de.djcloud.backend.user.UserRepository;

/**
 * Runs against the real datasource, which may already hold library tracks, so every genre here
 * gets a unique name and assertions only look at the DIRECT/SIBLING pools built from them (any
 * WILDCARD card may be an unrelated library track).
 *
 * <pre>
 * t1: A        (in the playlist)
 * t2: A        DIRECT
 * t3: A, B     DIRECT  (makes B a sibling of A)
 * t4: B        SIBLING via A
 * t5: C        WILDCARD until a C track is in the playlist
 * t6: C, D     DIRECT once t5 is added
 * t7: D        SIBLING via C once t5 is added
 * </pre>
 */
@SpringBootTest
@Transactional
class DigServiceIntegrationTest {

    @Autowired private DigService digService;
    @Autowired private PlaylistService playlistService;
    @Autowired private PlaylistRepository playlistRepository;
    @Autowired private TrackRepository trackRepository;
    @Autowired private GenreRepository genreRepository;
    @Autowired private UserRepository userRepository;

    private AppUserDetails editor;
    private Playlist playlist;
    private Track t1, t2, t3, t4, t5, t6, t7;

    @BeforeEach
    void seed() {
        String suffix = UUID.randomUUID().toString();
        Genre a = genre("A-" + suffix), b = genre("B-" + suffix), c = genre("C-" + suffix), d = genre("D-" + suffix);
        t1 = track(a); t2 = track(a); t3 = track(a, b); t4 = track(b);
        t5 = track(c); t6 = track(c, d); t7 = track(d);

        User owner = user("dig-editor-" + suffix, Role.EDITOR);
        editor = new AppUserDetails(owner);
        playlist = playlist(owner);
        playlistService.addTrack(playlist.getId(), new AddTrackRequest(t1.getId()), editor);
    }

    @Test
    void drawsDirectAndSiblingTracksBeforeWildcards() {
        Map<Long, DigCardResponse> drawn = drawUntilWildcard(playlist, editor);

        assertThat(drawn.keySet()).containsExactlyInAnyOrder(t2.getId(), t3.getId(), t4.getId());
        assertThat(drawn.get(t2.getId()).tier()).isEqualTo(DigTier.DIRECT);
        assertThat(drawn.get(t3.getId()).tier()).isEqualTo(DigTier.DIRECT);
        DigCardResponse sibling = drawn.get(t4.getId());
        assertThat(sibling.tier()).isEqualTo(DigTier.SIBLING);
        assertThat(sibling.matchedGenre()).startsWith("B-");
        assertThat(sibling.viaGenre()).startsWith("A-");
    }

    @Test
    void addingATrackWithANewGenreWidensThePool() {
        playlistService.addTrack(playlist.getId(), new AddTrackRequest(t5.getId()), editor);

        Map<Long, DigCardResponse> drawn = drawUntilWildcard(playlist, editor);

        assertThat(drawn.keySet()).contains(t6.getId(), t7.getId()).doesNotContain(t1.getId(), t5.getId());
        assertThat(drawn.get(t6.getId()).tier()).isEqualTo(DigTier.DIRECT);
        assertThat(drawn.get(t7.getId()).tier()).isEqualTo(DigTier.SIBLING);
        assertThat(drawn.get(t7.getId()).viaGenre()).startsWith("C-");
    }

    @Test
    void declinesArePerPlaylistAndRestartBringsThemBack() {
        digService.decline(playlist.getId(), t2.getId(), editor);
        digService.decline(playlist.getId(), t2.getId(), editor); // idempotent

        assertThat(drawUntilWildcard(playlist, editor).keySet()).doesNotContain(t2.getId());

        Playlist other = playlist(userRepository.findById(editor.getId()).orElseThrow());
        playlistService.addTrack(other.getId(), new AddTrackRequest(t1.getId()), editor);
        assertThat(drawUntilWildcard(other, editor).keySet()).contains(t2.getId());

        digService.undoDecline(playlist.getId(), t2.getId(), editor);
        assertThat(drawUntilWildcard(playlist, editor).keySet()).contains(t2.getId());

        digService.decline(playlist.getId(), t2.getId(), editor);
        digService.decline(playlist.getId(), t3.getId(), editor);
        digService.restart(playlist.getId(), editor);
        assertThat(drawUntilWildcard(playlist, editor).keySet()).contains(t2.getId(), t3.getId());
    }

    @Test
    void plainUsersAreForbidden() {
        AppUserDetails plain = new AppUserDetails(user("dig-user-" + UUID.randomUUID(), Role.USER));

        assertThatThrownBy(() -> digService.next(playlist.getId(), List.of(), plain))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("Not allowed");
    }

    @Test
    void bpmMatchAndHarmonicFiltersRestrictCandidatesAndReportCompatibility() {
        t1.setBpm(132);
        t1.setKey("8A");
        trackRepository.save(t1);

        t2.setBpm(134); // within ±8 BPM
        t2.setKey("9A"); // adjacent Camelot key
        trackRepository.save(t2);

        t3.setBpm(160); // outside ±8 BPM
        t3.setKey("3B"); // not harmonic with 8A
        trackRepository.save(t3);

        t4.setBpm(128); // within ±8 BPM
        t4.setKey("8B"); // relative major/minor
        trackRepository.save(t4);

        DigCardResponse filtered = digService.next(playlist.getId(), List.of(), true, true, editor).orElseThrow();
        assertThat(filtered.track().id()).isIn(t2.getId(), t4.getId());
        assertThat(filtered.playlistAvgBpm()).isEqualTo(132);
        assertThat(filtered.harmonicMatch()).isTrue();
        assertThat(filtered.matchedKey()).isEqualTo("8A");
        assertThat(filtered.remainingCount()).isGreaterThanOrEqualTo(2);
    }

    /** Draws cards (excluding what's been drawn, like the client's queue) until the first WILDCARD. */
    private Map<Long, DigCardResponse> drawUntilWildcard(Playlist target, AppUserDetails caller) {
        Map<Long, DigCardResponse> drawn = new HashMap<>();
        List<Long> exclude = new ArrayList<>();
        while (true) {
            DigCardResponse card = digService.next(target.getId(), exclude, caller).orElse(null);
            if (card == null || card.tier() == DigTier.WILDCARD) {
                return drawn;
            }
            drawn.put(card.track().id(), card);
            exclude.add(card.track().id());
        }
    }

    private Genre genre(String name) {
        Genre genre = new Genre();
        genre.setName(name);
        return genreRepository.save(genre);
    }

    private Track track(Genre... genres) {
        Track track = new Track();
        track.setTitle("dig-test");
        track.setStatus(TrackStatus.READY);
        track.setAddedAt(Instant.now());
        track.setGenres(new java.util.HashSet<>(Set.of(genres)));
        return trackRepository.save(track);
    }

    private User user(String username, Role role) {
        User user = new User();
        user.setUsername(username);
        user.setPassword("hash");
        user.setRole(role);
        return userRepository.save(user);
    }

    private Playlist playlist(User owner) {
        Playlist p = new Playlist();
        p.setName("Dig Test");
        p.setPublic(false);
        p.setOwner(owner);
        p.setCreatedAt(Instant.now());
        return playlistRepository.save(p);
    }
}
