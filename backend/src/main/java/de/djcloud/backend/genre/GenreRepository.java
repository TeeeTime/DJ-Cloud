package de.djcloud.backend.genre;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

@Repository
public interface GenreRepository extends JpaRepository<Genre, Long> {

    List<Genre> findByNameContainingIgnoreCaseOrderByNameAsc(String name, Pageable pageable);

    boolean existsByNameIgnoreCase(String name);

    Optional<Genre> findByNameIgnoreCase(String name);

    /** Genres with zero tagged tracks are naturally excluded by the inner join. */
    @Query("SELECT new de.djcloud.backend.genre.GenreDistributionResponse(g.name, COUNT(t)) " +
            "FROM Genre g JOIN g.songs t GROUP BY g.name ORDER BY COUNT(t) DESC")
    List<GenreDistributionResponse> distribution();

    /** Every genre tagged on at least one track of the playlist. */
    @Query("SELECT DISTINCT g FROM PlaylistTrack pt JOIN pt.track t JOIN t.genres g WHERE pt.playlist.id = :playlistId")
    List<Genre> findInPlaylist(@Param("playlistId") Long playlistId);

    /**
     * Sibling genres of the given set: genres tagged on a track next to one of {@code genreIds}, but
     * not in it themselves. Rows are {@code [siblingId (Long), siblingName, relatedGenreName]}.
     */
    @Query("SELECT DISTINCT g2.id, g2.name, g1.name FROM Track t JOIN t.genres g1 JOIN t.genres g2 " +
            "WHERE g1.id IN :genreIds AND g2.id NOT IN :genreIds")
    List<Object[]> findSiblingPairs(@Param("genreIds") Collection<Long> genreIds);
}
