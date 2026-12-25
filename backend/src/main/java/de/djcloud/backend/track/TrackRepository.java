package de.djcloud.backend.track;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import de.djcloud.backend.artist.Artist;

@Repository
public interface TrackRepository extends JpaRepository<Track, Long>, JpaSpecificationExecutor<Track>,
        TrackRepositoryCustom {

    List<Track> findByStatus(TrackStatus status);

    /** Tracks still missing ambient-mode bass reactivity data (see ReactivityBackfillRunner). */
    List<Track> findByStatusAndPreviewFileNameIsNotNullAndReactivityFileNameIsNullOrderById(TrackStatus status);

    /**
     * {@code @EntityGraph} eagerly loads {@code artists}/{@code genres} in this query so
     * {@link TrackResponse#fromEntity} can read them later — the session these lazy
     * {@code @ManyToMany} collections belong to is long closed by the time
     * {@code TrackController#handleDuplicateTrack} serializes the match.
     */
    @EntityGraph(attributePaths = { "artists", "genres" })
    Optional<Track> findFirstByContentHash(String contentHash);

    @EntityGraph(attributePaths = { "artists", "genres" })
    Optional<Track> findFirstByTitleIgnoreCaseAndArtistsContaining(String title, Artist artist);

    List<Track> findAllByOrderById();

    List<Track> findByDateAddedIsNull();

    List<Track> findByAddedAtIsNullOrderById();

    List<Track> findBySizeBytes(long sizeBytes);

    List<Track> findAllByOrderByAddedAtDesc(Pageable pageable);

    long countByAddedAtAfter(Instant instant);

    @Query("SELECT MIN(t.bpm) FROM Track t WHERE t.bpm > 0")
    Integer findMinBpm();

    @Query("SELECT MAX(t.bpm) FROM Track t WHERE t.bpm > 0")
    Integer findMaxBpm();

    @Query("SELECT MIN(t.durationSeconds) FROM Track t WHERE t.durationSeconds > 0")
    Integer findMinDurationSeconds();

    @Query("SELECT MAX(t.durationSeconds) FROM Track t WHERE t.durationSeconds > 0")
    Integer findMaxDurationSeconds();
}
