package de.djcloud.backend.dig;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface TrackDeclineRepository extends JpaRepository<TrackDecline, Long> {

    boolean existsByPlaylistIdAndUserIdAndTrackId(Long playlistId, Long userId, Long trackId);

    void deleteByPlaylistIdAndUserIdAndTrackId(Long playlistId, Long userId, Long trackId);

    /** Restart: forget every skip the user made for this playlist. */
    void deleteByPlaylistIdAndUserId(Long playlistId, Long userId);

    void deleteByPlaylistId(Long playlistId);

    void deleteByTrackId(Long trackId);
}
