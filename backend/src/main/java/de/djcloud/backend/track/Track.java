package de.djcloud.backend.track;

import de.djcloud.backend.artist.Artist;
import de.djcloud.backend.genre.Genre;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.ColumnDefault;

import java.time.Instant;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.Set;

@Entity
@Table(indexes = { @Index(name = "idx_track_title", columnList = "title"),
        @Index(name = "idx_track_content_hash", columnList = "contentHash") })
@Getter
@Setter
@NoArgsConstructor
public class Track {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String title;
    private int durationSeconds;
    private String key;
    private int bpm;
    private String fileFormat;

    /**
     * Size of the stored audio file in bytes — lets clients estimate disk space before downloading.
     * {@code @ColumnDefault("0")} is required, not cosmetic: without it, SQLite rejects the
     * {@code ALTER TABLE ... ADD COLUMN} this field's introduction triggers on any database that
     * already has track rows (a NOT NULL column with no default can only be added to an empty
     * table), and Hibernate logs that failure as a non-fatal warning rather than crashing startup —
     * so the column silently never gets added and every later query on Track fails instead.
     */
    @ColumnDefault("0")
    private long sizeBytes;

    /** Date the track was added to the library. Never set by the client — always the upload date. */
    private LocalDate dateAdded;

    /**
     * Exact moment the track was added — used for precise "recently added" ordering and "new" tagging;
     * {@code dateAdded}'s display in the track list is unaffected by this field.
     */
    private Instant addedAt;

    /** Name of the file as stored on disk (see app.storage.tracks-dir) — never exposed via the API directly. */
    private String fileName;

    /** SHA-256 hex digest of the stored file's bytes — used to detect exact-duplicate re-uploads. */
    private String contentHash;

    /**
     * Name of the generated streaming preview as stored on disk (see app.storage.previews-dir) —
     * null until the analysis pipeline finishes; never exposed via the API directly.
     */
    private String previewFileName;

    @Enumerated(EnumType.STRING)
    private TrackStatus status;

    /**
     * Bumped (to the current epoch millis) whenever the embedded cover art is replaced or removed via
     * {@code PUT/DELETE /api/tracks/{id}/cover}. Clients put it into the cover URL ({@code ?v=}), which
     * lets {@code GET /{id}/cover} be cached as immutable: a changed cover simply gets a new URL.
     * {@code 0} means "never changed since upload". {@code @ColumnDefault("0")} for the same SQLite
     * {@code ALTER TABLE ... ADD COLUMN} reason as {@link #sizeBytes}.
     */
    @ColumnDefault("0")
    private long coverVersion;

    /**
     * Precomputed 96-bar normalized waveform envelope (comma-separated integers 0..100) for Crate
     * Digger's scrubbable waveform. Kept nullable so SQLite {@code ALTER TABLE ... ADD COLUMN}
     * succeeds cleanly on existing databases and pre-existing tracks can be backfilled lazily.
     */
    @Column(length = 512)
    private String waveformPeaks;

    /**
     * Fraction ({@code 0..1}) of the track where the highest-energy 30-second section (the drop /
     * chorus) begins. Nullable for the same reason as {@link #waveformPeaks}.
     */
    private Double dropStartRatio;

    @ManyToMany
    @JoinTable(
            name = "track_artist",
            joinColumns = @JoinColumn(name = "track_id"),
            inverseJoinColumns = @JoinColumn(name = "artist_id"),
            indexes = { @Index(name = "idx_track_artist_track_id", columnList = "track_id"),
                    @Index(name = "idx_track_artist_artist_id", columnList = "artist_id") }
    )
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private Set<Artist> artists = new HashSet<>();

    @ManyToMany
    @JoinTable(
            name = "track_genre",
            joinColumns = @JoinColumn(name = "track_id"),
            inverseJoinColumns = @JoinColumn(name = "genre_id"),
            indexes = { @Index(name = "idx_track_genre_track_id", columnList = "track_id"),
                    @Index(name = "idx_track_genre_genre_id", columnList = "genre_id") }
    )
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private Set<Genre> genres = new HashSet<>();
}
