package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;

import javax.imageio.ImageIO;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

/**
 * Covers {@link TrackAnalysisPipeline#run}'s control flow around the two new steps — in
 * particular the failure-cleanup guarantee that the pre-remux original file is only ever deleted
 * once the remux output has passed re-validation AND the DB swap has committed.
 */
class TrackAnalysisPipelineTest {

    private static final Long TRACK_ID = 42L;
    private static final TrackAnalysisStatusService.RemuxMetadata METADATA = new TrackAnalysisStatusService.RemuxMetadata(
            "Title", Set.of(), Set.of(), 0, null);

    private TrackAnalysisStatusService statusService;
    private TrackStorageService trackStorageService;
    private AudioIntegrityValidator audioIntegrityValidator;
    private AudioRemuxer audioRemuxer;
    private AudioMetadataReader audioMetadataReader;
    private AudioMetadataWriter audioMetadataWriter;
    private PreviewGenerator previewGenerator;
    private AudioDecoder audioDecoder;
    private BpmAnalyzer bpmAnalyzer;
    private KeyAnalyzer keyAnalyzer;
    private BassReactivityAnalyzer bassReactivityAnalyzer;
    private TrackAnalysisPipeline pipeline;

    private File original;
    private File remuxOutput;
    private File previewFile;
    private File decodedWav;
    private File reactivityFile;

    @BeforeEach
    void setUp(@TempDir File tempDir) throws IOException {
        statusService = mock(TrackAnalysisStatusService.class);
        trackStorageService = mock(TrackStorageService.class);
        audioIntegrityValidator = mock(AudioIntegrityValidator.class);
        audioRemuxer = mock(AudioRemuxer.class);
        audioMetadataReader = mock(AudioMetadataReader.class);
        audioMetadataWriter = mock(AudioMetadataWriter.class);
        previewGenerator = mock(PreviewGenerator.class);
        audioDecoder = mock(AudioDecoder.class);
        bpmAnalyzer = mock(BpmAnalyzer.class);
        keyAnalyzer = mock(KeyAnalyzer.class);
        bassReactivityAnalyzer = mock(BassReactivityAnalyzer.class);
        pipeline = new TrackAnalysisPipeline(statusService, trackStorageService, audioIntegrityValidator,
                audioRemuxer, audioMetadataReader, audioMetadataWriter, previewGenerator, audioDecoder, bpmAnalyzer,
                keyAnalyzer, bassReactivityAnalyzer);

        original = new File(tempDir, "original.mp3");
        Files.write(original.toPath(), new byte[] { 1 });
        remuxOutput = new File(tempDir, "remux-output.mp3");
        Files.write(remuxOutput.toPath(), new byte[] { 2 });
        previewFile = new File(tempDir, "preview.mp3");
        decodedWav = new File(tempDir, "decoded.wav");
        reactivityFile = new File(tempDir, "reactivity.bin");

        when(statusService.markProcessing(TRACK_ID)).thenReturn(Optional.of("original.mp3"));
        when(trackStorageService.resolve("original.mp3")).thenReturn(original);
        when(audioRemuxer.targetExtension("mp3")).thenReturn("mp3");
        when(trackStorageService.newTrackFile("mp3")).thenReturn(remuxOutput);
        when(trackStorageService.newPreviewFile()).thenReturn(previewFile);
        when(trackStorageService.newReactivityFile()).thenReturn(reactivityFile);
        when(bassReactivityAnalyzer.analyze(previewFile, reactivityFile)).thenReturn(true);
        when(audioIntegrityValidator.validate(original)).thenReturn(true);
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.of(METADATA));
    }

    @Test
    void happyPath_runsAllFiveStepsInOrderAndDeletesOriginalOnlyAfterCommit() {
        when(audioRemuxer.remux(original, "mp3", remuxOutput, METADATA)).thenReturn(true);
        when(audioIntegrityValidator.validate(remuxOutput)).thenReturn(true);
        when(statusService.completeRemux(TRACK_ID, remuxOutput.getName(), "mp3", remuxOutput.length(), false))
                .thenReturn(true);
        when(previewGenerator.generate(remuxOutput, previewFile)).thenReturn(true);
        when(audioDecoder.decodeToWav(remuxOutput)).thenReturn(decodedWav);
        when(bpmAnalyzer.analyze(decodedWav)).thenReturn(OptionalInt.of(128));
        when(keyAnalyzer.analyze(decodedWav)).thenReturn(Optional.of("Am"));
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 128, "Am", reactivityFile.getName()))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult(null, null)));

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.run(TRACK_ID, steps::add);

        assertThat(steps).containsExactly(AnalysisStep.VALIDATION, AnalysisStep.REMUX,
                AnalysisStep.PREVIEW_GENERATION, AnalysisStep.BPM_ANALYSIS, AnalysisStep.KEY_ANALYSIS,
                AnalysisStep.REACTIVITY_ANALYSIS);
        verify(trackStorageService).delete(original);
        verify(trackStorageService, never()).delete(remuxOutput);
        verify(trackStorageService, never()).deletePreviewByFileName(any());
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void reanalysisWithExistingBpmAndKey_keepsThemWithoutDecodingAndDeletesOldPreview() {
        TrackAnalysisStatusService.RemuxMetadata analyzed = new TrackAnalysisStatusService.RemuxMetadata("Title",
                Set.of(), Set.of(), 124, "F#m");
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.of(analyzed));
        stubSuccessfulRemuxAndPreview(analyzed);
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 124, "F#m", reactivityFile.getName()))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult("old-preview.mp3", "old-reactivity.bin")));

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.run(TRACK_ID, steps::add);

        assertThat(steps).containsExactly(AnalysisStep.VALIDATION, AnalysisStep.REMUX,
                AnalysisStep.PREVIEW_GENERATION, AnalysisStep.REACTIVITY_ANALYSIS);
        verify(audioDecoder, never()).decodeToWav(any());
        verify(bpmAnalyzer, never()).analyze(any());
        verify(keyAnalyzer, never()).analyze(any());
        verify(statusService).markReady(TRACK_ID, previewFile.getName(), 124, "F#m", reactivityFile.getName());
        verify(trackStorageService).deletePreviewByFileName("old-preview.mp3");
        verify(trackStorageService).deleteReactivityByFileName("old-reactivity.bin");
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void reanalysisWithOnlyKeySet_detectsBpmButKeepsKey() {
        TrackAnalysisStatusService.RemuxMetadata keyOnly = new TrackAnalysisStatusService.RemuxMetadata("Title",
                Set.of(), Set.of(), 0, "Am");
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.of(keyOnly));
        stubSuccessfulRemuxAndPreview(keyOnly);
        when(audioDecoder.decodeToWav(remuxOutput)).thenReturn(decodedWav);
        when(bpmAnalyzer.analyze(decodedWav)).thenReturn(OptionalInt.of(128));
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 128, "Am", reactivityFile.getName()))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult(null, null)));

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.run(TRACK_ID, steps::add);

        assertThat(steps).containsExactly(AnalysisStep.VALIDATION, AnalysisStep.REMUX,
                AnalysisStep.PREVIEW_GENERATION, AnalysisStep.BPM_ANALYSIS, AnalysisStep.REACTIVITY_ANALYSIS);
        verify(keyAnalyzer, never()).analyze(any());
        verify(statusService).markReady(TRACK_ID, previewFile.getName(), 128, "Am", reactivityFile.getName());
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void explicitReanalysis_redetectsAndOverwritesExistingBpmAndKey() {
        TrackAnalysisStatusService.RemuxMetadata analyzed = new TrackAnalysisStatusService.RemuxMetadata("Title",
                Set.of(), Set.of(), 116, "F#m");
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.of(analyzed));
        stubSuccessfulRemuxAndPreview(analyzed);
        when(audioDecoder.decodeToWav(remuxOutput)).thenReturn(decodedWav);
        when(bpmAnalyzer.analyze(decodedWav)).thenReturn(OptionalInt.of(174));
        when(keyAnalyzer.analyze(decodedWav)).thenReturn(Optional.of("Am"));
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 174, "Am", reactivityFile.getName()))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult(null, null)));

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.run(TRACK_ID, true, steps::add);

        assertThat(steps).containsExactly(AnalysisStep.VALIDATION, AnalysisStep.REMUX,
                AnalysisStep.PREVIEW_GENERATION, AnalysisStep.BPM_ANALYSIS, AnalysisStep.KEY_ANALYSIS,
                AnalysisStep.REACTIVITY_ANALYSIS);
        verify(statusService).markReady(TRACK_ID, previewFile.getName(), 174, "Am", reactivityFile.getName());
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void explicitReanalysis_keepsExistingValuesWhenRedetectionFails() {
        TrackAnalysisStatusService.RemuxMetadata analyzed = new TrackAnalysisStatusService.RemuxMetadata("Title",
                Set.of(), Set.of(), 124, "F#m");
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.of(analyzed));
        stubSuccessfulRemuxAndPreview(analyzed);
        when(audioDecoder.decodeToWav(remuxOutput)).thenReturn(decodedWav);
        when(bpmAnalyzer.analyze(decodedWav)).thenReturn(OptionalInt.empty());
        when(keyAnalyzer.analyze(decodedWav)).thenReturn(Optional.empty());
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 124, "F#m", reactivityFile.getName()))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult(null, null)));

        pipeline.run(TRACK_ID, true, step -> { });

        verify(statusService).markReady(TRACK_ID, previewFile.getName(), 124, "F#m", reactivityFile.getName());
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void reactivityFailure_isNonFatal_trackBecomesReadyWithoutReactivity() {
        TrackAnalysisStatusService.RemuxMetadata analyzed = new TrackAnalysisStatusService.RemuxMetadata("Title",
                Set.of(), Set.of(), 124, "F#m");
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.of(analyzed));
        stubSuccessfulRemuxAndPreview(analyzed);
        when(bassReactivityAnalyzer.analyze(previewFile, reactivityFile)).thenReturn(false);
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 124, "F#m", null))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult("old-preview.mp3",
                        "old-reactivity.bin")));

        pipeline.run(TRACK_ID, step -> {
        });

        verify(statusService).markReady(TRACK_ID, previewFile.getName(), 124, "F#m", null);
        verify(trackStorageService).deleteReactivityByFileName(reactivityFile.getName());
        // the old data belonged to the old preview; the backfill will retry on next startup
        verify(trackStorageService).deleteReactivityByFileName("old-reactivity.bin");
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void reactivityBackfill_attachesResultToStillUnchangedTrack() throws IOException {
        Files.write(previewFile.toPath(), new byte[] { 3 });
        when(statusService.findPreviewNeedingReactivity(TRACK_ID)).thenReturn(Optional.of("preview.mp3"));
        when(trackStorageService.resolvePreview("preview.mp3")).thenReturn(previewFile);
        when(statusService.attachReactivity(TRACK_ID, "preview.mp3", reactivityFile.getName())).thenReturn(true);

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.runReactivityBackfill(TRACK_ID, steps::add);

        assertThat(steps).containsExactly(AnalysisStep.REACTIVITY_ANALYSIS);
        verify(statusService).attachReactivity(TRACK_ID, "preview.mp3", reactivityFile.getName());
        verify(trackStorageService, never()).deleteReactivityByFileName(any());
        verify(statusService, never()).markProcessing(any());
        verify(statusService, never()).markFailed(any());
    }

    @Test
    void reactivityBackfill_discardsResultWhenTrackChangedMeanwhile() throws IOException {
        Files.write(previewFile.toPath(), new byte[] { 3 });
        when(statusService.findPreviewNeedingReactivity(TRACK_ID)).thenReturn(Optional.of("preview.mp3"));
        when(trackStorageService.resolvePreview("preview.mp3")).thenReturn(previewFile);
        when(statusService.attachReactivity(TRACK_ID, "preview.mp3", reactivityFile.getName())).thenReturn(false);

        pipeline.runReactivityBackfill(TRACK_ID, step -> {
        });

        verify(trackStorageService).deleteReactivityByFileName(reactivityFile.getName());
        verify(statusService, never()).markFailed(any());
    }

    @Test
    void reactivityBackfill_skipsTrackThatNoLongerNeedsIt() {
        when(statusService.findPreviewNeedingReactivity(TRACK_ID)).thenReturn(Optional.empty());

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.runReactivityBackfill(TRACK_ID, steps::add);

        assertThat(steps).isEmpty();
        verify(bassReactivityAnalyzer, never()).analyze(any(), any());
    }

    private void stubSuccessfulRemuxAndPreview(TrackAnalysisStatusService.RemuxMetadata metadata) {
        when(audioRemuxer.remux(original, "mp3", remuxOutput, metadata)).thenReturn(true);
        when(audioIntegrityValidator.validate(remuxOutput)).thenReturn(true);
        when(statusService.completeRemux(TRACK_ID, remuxOutput.getName(), "mp3", remuxOutput.length(), false))
                .thenReturn(true);
        when(previewGenerator.generate(remuxOutput, previewFile)).thenReturn(true);
    }

    @Test
    void validationFailure_neverInvokesRemuxerAndTouchesNoFiles() {
        when(audioIntegrityValidator.validate(original)).thenReturn(false);

        List<AnalysisStep> steps = new ArrayList<>();
        pipeline.run(TRACK_ID, steps::add);

        assertThat(steps).containsExactly(AnalysisStep.VALIDATION);
        verify(audioRemuxer, never()).remux(any(), any(), any(), any());
        verify(trackStorageService, never()).delete(any());
        verify(statusService).markFailed(TRACK_ID);
    }

    @Test
    void metadataMissingBeforeRemux_stopsWithoutTouchingFilesOrFailingTrack() {
        when(statusService.findRemuxMetadata(TRACK_ID)).thenReturn(Optional.empty());

        pipeline.run(TRACK_ID, step -> {
        });

        verify(audioRemuxer, never()).remux(any(), any(), any(), any());
        verify(trackStorageService, never()).delete(any());
        // the track was deleted mid-pipeline — not an analysis failure, so it must not be marked FAILED
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void remuxFailure_deletesOnlyTheNewFileAndLeavesOriginalInPlace() {
        when(audioRemuxer.remux(original, "mp3", remuxOutput, METADATA)).thenReturn(false);

        pipeline.run(TRACK_ID, step -> {
        });

        verify(trackStorageService).delete(remuxOutput);
        verify(trackStorageService, never()).delete(original);
        verify(statusService).markFailed(TRACK_ID);
        verify(previewGenerator, never()).generate(any(), any());
    }

    @Test
    void postRemuxValidationFailure_deletesOnlyTheNewFileAndLeavesOriginalInPlace() {
        when(audioRemuxer.remux(original, "mp3", remuxOutput, METADATA)).thenReturn(true);
        when(audioIntegrityValidator.validate(remuxOutput)).thenReturn(false);

        pipeline.run(TRACK_ID, step -> {
        });

        verify(trackStorageService).delete(remuxOutput);
        verify(trackStorageService, never()).delete(original);
        verify(statusService).markFailed(TRACK_ID);
    }

    @Test
    void completeRemuxReturningFalse_cleansUpNewFileAndStopsWithoutFailingTrack() {
        when(audioRemuxer.remux(original, "mp3", remuxOutput, METADATA)).thenReturn(true);
        when(audioIntegrityValidator.validate(remuxOutput)).thenReturn(true);
        when(statusService.completeRemux(TRACK_ID, remuxOutput.getName(), "mp3", remuxOutput.length(), false))
                .thenReturn(false);

        pipeline.run(TRACK_ID, step -> {
        });

        verify(trackStorageService).delete(remuxOutput);
        verify(trackStorageService, never()).delete(original);
        verify(previewGenerator, never()).generate(any(), any());
        // the track was deleted mid-pipeline — not an analysis failure, so it must not be marked FAILED
        verify(statusService, never()).markFailed(TRACK_ID);
    }

    @Test
    void remux_cropsNonSquareCoverToSquareAndBumpsCoverVersion() throws IOException {
        BufferedImage wide = new BufferedImage(120, 60, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = wide.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 120, 60);
        g.setColor(Color.GREEN);
        g.fillRect(30, 0, 60, 60);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(wide, "png", out);

        when(audioMetadataReader.readArtwork(original)).thenReturn(new CoverArt(out.toByteArray(), "image/png"));
        when(audioRemuxer.remux(original, "mp3", remuxOutput, METADATA)).thenReturn(true);
        when(audioIntegrityValidator.validate(remuxOutput)).thenReturn(true);
        when(statusService.completeRemux(TRACK_ID, remuxOutput.getName(), "mp3", remuxOutput.length(), true))
                .thenReturn(true);
        when(previewGenerator.generate(remuxOutput, previewFile)).thenReturn(true);
        when(audioDecoder.decodeToWav(remuxOutput)).thenReturn(decodedWav);
        when(bpmAnalyzer.analyze(decodedWav)).thenReturn(OptionalInt.of(128));
        when(keyAnalyzer.analyze(decodedWav)).thenReturn(Optional.of("Am"));
        when(statusService.markReady(TRACK_ID, previewFile.getName(), 128, "Am", reactivityFile.getName()))
                .thenReturn(Optional.of(new TrackAnalysisStatusService.ReadyResult(null, null)));

        pipeline.run(TRACK_ID, step -> {
        });

        ArgumentCaptor<byte[]> bytesCaptor = ArgumentCaptor.forClass(byte[].class);
        ArgumentCaptor<String> mimeCaptor = ArgumentCaptor.forClass(String.class);
        verify(audioMetadataWriter).writeArtwork(org.mockito.ArgumentMatchers.eq(remuxOutput), bytesCaptor.capture(),
                mimeCaptor.capture());
        verify(statusService).completeRemux(TRACK_ID, remuxOutput.getName(), "mp3", remuxOutput.length(), true);

        BufferedImage written = ImageIO.read(new ByteArrayInputStream(bytesCaptor.getValue()));
        assertThat(written.getWidth()).isEqualTo(60);
        assertThat(written.getHeight()).isEqualTo(60);
        assertThat(mimeCaptor.getValue()).isEqualTo("image/png");
    }
}
