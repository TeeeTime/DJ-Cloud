package de.djcloud.backend.track;

import java.io.File;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * One-time (and self-healing, since it re-checks every startup) backfill that center-crops any
 * existing non-square embedded cover art to a 1:1 square — matching what {@link
 * TrackAnalysisPipeline} and {@link TrackService#updateCover} now enforce for new uploads and cover
 * edits.
 *
 * <p>Idempotent and cheap on subsequent restarts: {@link CoverImages#cropToSquare} inspects image
 * dimensions from the header first without decoding pixels and returns the original instance as-is
 * for already-square covers, so those files are skipped without any disk or DB writes. Every
 * cropped track gets its {@code coverVersion} bumped so browsers drop any previously cached
 * non-square thumbnails.
 */
@Component
@Order(2)
@RequiredArgsConstructor
@Slf4j
public class SquareCoverBackfillRunner implements ApplicationRunner {

    private final TrackRepository trackRepository;
    private final TrackStorageService trackStorageService;
    private final AudioMetadataReader audioMetadataReader;
    private final AudioMetadataWriter audioMetadataWriter;

    @Override
    public void run(ApplicationArguments args) {
        int cropped = 0;
        int failed = 0;

        for (Track track : trackRepository.findAll()) {
            if (track.getFileName() == null) {
                continue;
            }

            File file = trackStorageService.resolve(track.getFileName());
            if (!file.exists()) {
                continue;
            }

            CoverArt existing = audioMetadataReader.readArtwork(file);
            if (existing == null) {
                continue;
            }

            CoverArt squared = CoverImages.cropToSquare(existing);
            if (squared == existing) {
                continue;
            }

            try {
                audioMetadataWriter.writeArtwork(file, squared.data(), squared.mimeType());
                track.setSizeBytes(file.length());
                track.setCoverVersion(Math.max(System.currentTimeMillis(), track.getCoverVersion() + 1));
                trackRepository.save(track);
                cropped++;
            } catch (AudioMetadataException ex) {
                failed++;
                log.warn("Could not crop cover art to square for track {}: {}", track.getId(), ex.getMessage());
            }
        }

        if (cropped > 0 || failed > 0) {
            log.info("Cropped non-square cover art to square for {} track(s) ({} failed)", cropped, failed);
        }
    }
}
