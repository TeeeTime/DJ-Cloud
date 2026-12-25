package de.djcloud.backend.dig;

import java.time.Instant;

import de.djcloud.backend.playlist.Playlist;
import de.djcloud.backend.track.Track;
import de.djcloud.backend.user.User;
import jakarta.persistence.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * A track a user swiped away in Crate Digger for one specific playlist. Scoped per playlist on
 * purpose: a track that doesn't fit a techno playlist may well fit a chill one. Restarting a
 * playlist's dig deletes all of the caller's rows for it.
 */
@Entity
@Table(name = "track_decline",
        uniqueConstraints = @UniqueConstraint(columnNames = { "playlist_id", "user_id", "track_id" }))
@Getter
@Setter
@NoArgsConstructor
public class TrackDecline {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(optional = false)
    @JoinColumn(name = "playlist_id")
    private Playlist playlist;

    @ManyToOne(optional = false)
    @JoinColumn(name = "user_id")
    private User user;

    @ManyToOne(optional = false)
    @JoinColumn(name = "track_id")
    private Track track;

    private Instant declinedAt;
}
