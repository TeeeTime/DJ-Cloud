package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

class TrackAnalysisQueueTest {

    private ThreadPoolTaskExecutor executor;
    private TrackAnalysisPipeline pipeline;
    private TrackAnalysisQueue queue;

    @BeforeEach
    void setUp() {
        executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(1);
        executor.setMaxPoolSize(1);
        executor.setQueueCapacity(Integer.MAX_VALUE);
        executor.setThreadNamePrefix("test-analysis-");
        executor.initialize();

        pipeline = mock(TrackAnalysisPipeline.class);
        queue = new TrackAnalysisQueue(executor, pipeline);
    }

    @AfterEach
    void tearDown() {
        executor.shutdown();
    }

    @Test
    void pendingFullAnalysisTrackIds_tracksActiveAndQueuedFullJobsAndExcludesReactivityBackfills()
            throws InterruptedException {
        CountDownLatch firstStarted = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);
        CountDownLatch thirdFinished = new CountDownLatch(1);

        doAnswer(invocation -> {
            firstStarted.countDown();
            releaseFirst.await(5, TimeUnit.SECONDS);
            return null;
        }).when(pipeline).run(eq(1L), eq(true), any());

        doAnswer(invocation -> {
            thirdFinished.countDown();
            return null;
        }).when(pipeline).run(eq(3L), eq(false), any());

        queue.enqueue(1L, "Track 1", true);
        assertThat(firstStarted.await(5, TimeUnit.SECONDS)).isTrue();

        queue.enqueueReactivityBackfill(2L, "Track 2");
        queue.enqueue(3L, "Track 3", false);

        assertThat(queue.pendingFullAnalysisTrackIds()).containsExactlyInAnyOrder(1L, 3L);

        releaseFirst.countDown();
        assertThat(thirdFinished.await(5, TimeUnit.SECONDS)).isTrue();

        // Wait until the single worker thread clears activeJob after pipeline.run returns.
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (!queue.pendingFullAnalysisTrackIds().isEmpty() && System.nanoTime() < deadline) {
            Thread.sleep(10);
        }
        assertThat(queue.pendingFullAnalysisTrackIds()).isEmpty();
    }

    @Test
    void reactivityBackfill_doesNotRemoveQueuedFullAnalysisForSameTrack() throws InterruptedException {
        CountDownLatch backfillStarted = new CountDownLatch(1);
        CountDownLatch releaseBackfill = new CountDownLatch(1);
        CountDownLatch fullFinished = new CountDownLatch(1);

        doAnswer(invocation -> {
            backfillStarted.countDown();
            releaseBackfill.await(5, TimeUnit.SECONDS);
            return null;
        }).when(pipeline).runReactivityBackfill(eq(10L), any());

        doAnswer(invocation -> {
            fullFinished.countDown();
            return null;
        }).when(pipeline).run(eq(10L), eq(true), any());

        queue.enqueueReactivityBackfill(10L, "Same Track");
        assertThat(backfillStarted.await(5, TimeUnit.SECONDS)).isTrue();

        queue.enqueue(10L, "Same Track", true);

        assertThat(queue.pendingFullAnalysisTrackIds()).containsExactly(10L);

        releaseBackfill.countDown();
        assertThat(fullFinished.await(5, TimeUnit.SECONDS)).isTrue();

        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (!queue.pendingFullAnalysisTrackIds().isEmpty() && System.nanoTime() < deadline) {
            Thread.sleep(10);
        }
        assertThat(queue.pendingFullAnalysisTrackIds()).isEmpty();
    }
}
