package de.djcloud.backend.track;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedDeque;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.stereotype.Component;

import de.djcloud.backend.track.TrackAnalysisQueueResponse.ProcessingInfo;
import de.djcloud.backend.track.TrackAnalysisQueueResponse.QueuedTrackInfo;

/**
 * Public entry point for both submitting a track for analysis and reading live queue/progress
 * state. Backed by a single-threaded {@code ThreadPoolTaskExecutor} (see {@code AsyncConfig}), so
 * tracks are always processed one at a time, strictly in the order they were enqueued.
 */
@Component
public class TrackAnalysisQueue {

    private final ThreadPoolTaskExecutor executor;
    private final TrackAnalysisPipeline pipeline;
    private final ConcurrentLinkedDeque<QueuedTrack> waiting = new ConcurrentLinkedDeque<>();
    private volatile CurrentTask current;
    private volatile ActiveJob activeJob;

    public TrackAnalysisQueue(@Qualifier("trackAnalysisExecutor") ThreadPoolTaskExecutor executor,
            TrackAnalysisPipeline pipeline) {
        this.executor = executor;
        this.pipeline = pipeline;
    }

    /**
     * The title is captured here rather than looked up from the DB in {@link #snapshot()} so
     * every polling client (uploader and viewers alike) sees the same denormalized value without
     * a repository round-trip on every poll.
     */
    public void enqueue(Long trackId, String title) {
        enqueue(trackId, title, false);
    }

    /**
     * @param redetectBpmAndKey see {@link TrackAnalysisPipeline#run(Long, boolean, java.util.function.Consumer)}.
     *                          Held in memory only: if the server restarts before the track is
     *                          processed, the startup runner re-queues it without the flag.
     */
    public void enqueue(Long trackId, String title, boolean redetectBpmAndKey) {
        QueuedTrack entry = new QueuedTrack(trackId, title, true);
        waiting.addLast(entry);
        executor.execute(() -> processOne(entry, redetectBpmAndKey));
    }

    /**
     * Queues a reactivity-only backfill for an already-{@code READY} track (see {@link
     * TrackAnalysisPipeline#runReactivityBackfill}). Shares the single worker and its strict order
     * with full analyses.
     */
    public void enqueueReactivityBackfill(Long trackId, String title) {
        QueuedTrack entry = new QueuedTrack(trackId, title, false);
        waiting.addLast(entry);
        executor.execute(() -> {
            activeJob = new ActiveJob(trackId, false);
            waiting.removeFirstOccurrence(entry);
            try {
                pipeline.runReactivityBackfill(trackId, step -> current = new CurrentTask(trackId, title, step));
            } finally {
                current = null;
                activeJob = null;
            }
        });
    }

    private void processOne(QueuedTrack entry, boolean redetectBpmAndKey) {
        activeJob = new ActiveJob(entry.trackId(), true);
        waiting.removeFirstOccurrence(entry);
        try {
            pipeline.run(entry.trackId(), redetectBpmAndKey,
                    step -> current = new CurrentTask(entry.trackId(), entry.title(), step));
        } finally {
            current = null;
            activeJob = null;
        }
    }

    public Set<Long> pendingFullAnalysisTrackIds() {
        Set<Long> ids = new HashSet<>();
        ActiveJob active = activeJob;
        if (active != null && active.fullAnalysis()) {
            ids.add(active.trackId());
        }
        for (QueuedTrack queued : waiting) {
            if (queued.fullAnalysis()) {
                ids.add(queued.trackId());
            }
        }
        return ids;
    }

    public TrackAnalysisQueueResponse snapshot() {
        CurrentTask snapshot = current;
        ProcessingInfo processing = snapshot == null ? null
                : new ProcessingInfo(snapshot.trackId(), snapshot.title(), snapshot.step());
        List<QueuedTrackInfo> queued = waiting.stream()
                .map(t -> new QueuedTrackInfo(t.trackId(), t.title()))
                .toList();
        return new TrackAnalysisQueueResponse(queued, processing);
    }

    private record QueuedTrack(Long trackId, String title, boolean fullAnalysis) {
    }

    private record ActiveJob(Long trackId, boolean fullAnalysis) {
    }

    private record CurrentTask(Long trackId, String title, AnalysisStep step) {
    }
}
