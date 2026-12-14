package de.djcloud.backend.track;

import java.util.LinkedHashSet;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import de.djcloud.backend.artist.Artist;
import de.djcloud.backend.genre.Genre;
import lombok.RequiredArgsConstructor;

/**
 * The only class in the analysis pipeline that touches the database. Kept to short, separate
 * transactions — one {@code findById} + mutate + {@code save} each — so a transaction is never held
 * open across a slow external-process call, which matters given this app's SQLite connection pool is
 * capped at a single connection.
 *
 * <p>Every method re-fetches by id and is a safe no-op if the track was deleted while queued or
 * mid-processing, rather than throwing.
 */
@Service
@RequiredArgsConstructor
class TrackAnalysisStatusService {

    private final TrackRepository trackRepository;

    @Transactional
    Optional<String> markProcessing(Long trackId) {
        return trackRepository.findById(trackId).map(track -> {
            track.setStatus(TrackStatus.PROCESSING);
            trackRepository.save(track);
            return track.getFileName();
        });
    }

    /**
     * Returns the track's previous preview and reactivity file names (either possibly {@code null}),
     * so the caller can clean them up after a re-analysis — or empty if the track was deleted
     * mid-pipeline.
     *
     * @param reactivityFileName {@code null} if the (optional) reactivity analysis failed
     */
    @Transactional
    Optional<ReadyResult> markReady(Long trackId, String previewFileName, int bpm, String key,
            String reactivityFileName) {
        return trackRepository.findById(trackId).map(track -> {
            ReadyResult previous = new ReadyResult(track.getPreviewFileName(), track.getReactivityFileName());
            track.setStatus(TrackStatus.READY);
            track.setPreviewFileName(previewFileName);
            track.setReactivityFileName(reactivityFileName);
            track.setBpm(bpm);
            track.setKey(key);
            trackRepository.save(track);
            return previous;
        });
    }

    record ReadyResult(String previousPreviewFileName, String previousReactivityFileName) {
    }

    /** The preview to analyse for a reactivity backfill, if the track still needs one. */
    @Transactional(readOnly = true)
    Optional<String> findPreviewNeedingReactivity(Long trackId) {
        return trackRepository.findById(trackId)
                .filter(track -> track.getStatus() == TrackStatus.READY)
                .filter(track -> track.getReactivityFileName() == null)
                .map(Track::getPreviewFileName);
    }

    /**
     * Attaches a backfilled reactivity file, but only if the track is still {@code READY}, still
     * has the preview it was computed from, and still has none — a re-analysis or delete may have
     * happened while it was being computed. Returns false if it wasn't attached; the caller then
     * owns (and should delete) the file.
     */
    @Transactional
    boolean attachReactivity(Long trackId, String analysedPreviewFileName, String reactivityFileName) {
        return trackRepository.findById(trackId)
                .filter(track -> track.getStatus() == TrackStatus.READY)
                .filter(track -> analysedPreviewFileName.equals(track.getPreviewFileName()))
                .filter(track -> track.getReactivityFileName() == null)
                .map(track -> {
                    track.setReactivityFileName(reactivityFileName);
                    trackRepository.save(track);
                    return true;
                }).orElse(false);
    }

    @Transactional
    void markFailed(Long trackId) {
        trackRepository.findById(trackId).ifPresent(track -> {
            track.setStatus(TrackStatus.FAILED);
            trackRepository.save(track);
        });
    }

    /** Plain artist/genre names for re-embedding into a remuxed file — see {@link
     * AudioMetadataWriter}'s name-collection {@code write} overload for why these are extracted
     * here, inside the transaction, rather than handed out as entities. Also carries the track's
     * current BPM/key ({@code 0}/{@code null} when not yet known) so a re-analysis keeps values the
     * user may have set instead of overwriting them. */
    record RemuxMetadata(String title, Set<String> artistNames, Set<String> genreNames, int bpm, String key) {
    }

    @Transactional(readOnly = true)
    Optional<RemuxMetadata> findRemuxMetadata(Long trackId) {
        return trackRepository.findById(trackId).map(track -> new RemuxMetadata(track.getTitle(),
                track.getArtists().stream().map(Artist::getName).collect(Collectors.toCollection(LinkedHashSet::new)),
                track.getGenres().stream().map(Genre::getName).collect(Collectors.toCollection(LinkedHashSet::new)),
                track.getBpm(), track.getKey()));
    }

    /** Swaps a track's stored file over to the remux step's output. Returns false (a safe no-op
     * for the caller) if the track was deleted mid-pipeline. */
    @Transactional
    boolean completeRemux(Long trackId, String newFileName, String newFileFormat, long newSizeBytes,
            boolean bumpCoverVersion) {
        return trackRepository.findById(trackId).map(track -> {
            track.setFileName(newFileName);
            track.setFileFormat(newFileFormat);
            track.setSizeBytes(newSizeBytes);
            if (bumpCoverVersion) {
                track.setCoverVersion(Math.max(System.currentTimeMillis(), track.getCoverVersion() + 1));
            }
            trackRepository.save(track);
            return true;
        }).orElse(false);
    }
}
