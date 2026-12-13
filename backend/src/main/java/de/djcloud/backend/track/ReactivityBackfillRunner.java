package de.djcloud.backend.track;

import java.util.List;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Runs once on startup and queues a reactivity-only analysis for every {@code READY} track that
 * has a preview but no ambient-mode bass reactivity data yet: tracks analysed before the feature
 * existed, or whose reactivity analysis failed. Only the first startup after the feature ships has
 * real work to do; after that it's normally a no-op. The jobs share the regular analysis queue, so
 * uploads made meanwhile wait their turn.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class ReactivityBackfillRunner implements ApplicationRunner {

    private final TrackRepository trackRepository;
    private final TrackAnalysisQueue trackAnalysisQueue;

    @Override
    @Transactional(readOnly = true)
    public void run(ApplicationArguments args) {
        List<Track> tracks = trackRepository
                .findByStatusAndPreviewFileNameIsNotNullAndReactivityFileNameIsNullOrderById(TrackStatus.READY);
        tracks.forEach(track -> trackAnalysisQueue.enqueueReactivityBackfill(track.getId(), track.getTitle()));
        if (!tracks.isEmpty()) {
            log.info("Queued {} track(s) for bass reactivity backfill", tracks.size());
        }
    }
}
