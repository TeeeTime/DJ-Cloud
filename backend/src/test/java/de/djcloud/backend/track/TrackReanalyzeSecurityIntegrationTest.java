package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.greaterThanOrEqualTo;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

import de.djcloud.backend.auth.AppUserDetails;
import de.djcloud.backend.auth.JwtService;
import de.djcloud.backend.user.Role;
import de.djcloud.backend.user.User;
import de.djcloud.backend.user.UserRepository;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class TrackReanalyzeSecurityIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private TrackRepository trackRepository;

    @Autowired
    private JwtService jwtService;

    @MockitoBean
    private TrackAnalysisQueue trackAnalysisQueue;

    private Track testTrack;

    @BeforeEach
    void setUp() {
        when(trackAnalysisQueue.pendingFullAnalysisTrackIds()).thenReturn(Set.of());

        Track track = new Track();
        track.setTitle("Security Test Track");
        track.setStatus(TrackStatus.READY);
        track.setAddedAt(Instant.now());
        testTrack = trackRepository.save(track);
    }

    private String bearerTokenFor(Role role) {
        User user = new User();
        user.setUsername("reanalyze-" + role.name().toLowerCase() + "-" + UUID.randomUUID());
        user.setPassword("hash");
        user.setRole(role);
        user = userRepository.save(user);
        return "Bearer " + jwtService.generateToken(new AppUserDetails(user));
    }

    @Test
    void reanalyzeAll_requiresAdminRole() throws Exception {
        mockMvc.perform(post("/api/tracks/reanalyze"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/tracks/reanalyze")
                .header("Authorization", bearerTokenFor(Role.USER)))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/tracks/reanalyze")
                .header("Authorization", bearerTokenFor(Role.EDITOR)))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/tracks/reanalyze")
                .header("Authorization", bearerTokenFor(Role.ADMIN)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.queuedCount").value(greaterThanOrEqualTo(1)));

        Track updated = trackRepository.findById(testTrack.getId()).orElseThrow();
        assertThat(updated.getStatus()).isEqualTo(TrackStatus.QUEUED);
    }

    @Test
    void singleReanalyze_remainsAllowedForEditorAndForbiddenForUser() throws Exception {
        mockMvc.perform(post("/api/tracks/{id}/reanalyze", testTrack.getId())
                .header("Authorization", bearerTokenFor(Role.USER)))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/tracks/{id}/reanalyze", testTrack.getId())
                .header("Authorization", bearerTokenFor(Role.EDITOR)))
                .andExpect(status().isNoContent());
    }
}
