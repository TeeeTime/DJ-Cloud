package de.djcloud.backend.track;

import java.io.File;
import java.util.Locale;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.function.Consumer;

import org.springframework.stereotype.Component;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Runs the analysis steps for one track, in order: validate the upload's integrity, remux it
 * (strip any DJ-software metadata/chunks, re-encoding to WAV for anything that isn't already
 * mp3/wav), generate a streaming preview, detect BPM, detect musical key (the last two only if the
 * track doesn't already have a value, so a re-analysis never overwrites them), then compute the
 * ambient-mode bass reactivity from the preview. Reactivity is optional: its failure is logged and
 * the track still becomes {@code READY}, without the data. Otherwise, the first step to fail
 * (or any unexpected exception) marks the track {@code FAILED} and skips the rest — this method
 * must never let an exception escape, since it runs directly on the single analysis worker thread
 * and an uncaught exception there would silently kill and respawn that thread.
 */
@Component
@RequiredArgsConstructor
@Slf4j
class TrackAnalysisPipeline {

    private final TrackAnalysisStatusService statusService;
    private final TrackStorageService trackStorageService;
    private final AudioIntegrityValidator audioIntegrityValidator;
    private final AudioRemuxer audioRemuxer;
    private final AudioMetadataReader audioMetadataReader;
    private final AudioMetadataWriter audioMetadataWriter;
    private final PreviewGenerator previewGenerator;
    private final AudioDecoder audioDecoder;
    private final BpmAnalyzer bpmAnalyzer;
    private final KeyAnalyzer keyAnalyzer;
    private final BassReactivityAnalyzer bassReactivityAnalyzer;

    void run(Long trackId, Consumer<AnalysisStep> onStep) {
        run(trackId, false, onStep);
    }

    /**
     * @param redetectBpmAndKey detect BPM and key even if the track already has them (an explicit
     *                          re-analysis); otherwise existing values (from file tags, an earlier
     *                          analysis, or the user) are kept and only missing ones are detected
     */
    void run(Long trackId, boolean redetectBpmAndKey, Consumer<AnalysisStep> onStep) {
        Optional<String> fileName = statusService.markProcessing(trackId);
        if (fileName.isEmpty()) {
            return; // track was deleted before its turn came up
        }

        File original = fileName.get() == null ? null : trackStorageService.resolve(fileName.get());
        if (original == null || !original.exists()) {
            log.warn("Track {} has no audio file on disk; marking analysis failed", trackId);
            statusService.markFailed(trackId);
            return;
        }

        File currentFile = original;
        File remuxOutput = null;
        File previewFile = null;
        File decodedWav = null;
        File reactivityFile = null;
        try {
            onStep.accept(AnalysisStep.VALIDATION);
            if (!audioIntegrityValidator.validate(original)) {
                fail(trackId, previewFile, null, "validation");
                return;
            }

            onStep.accept(AnalysisStep.REMUX);
            Optional<TrackAnalysisStatusService.RemuxMetadata> metadata = statusService.findRemuxMetadata(trackId);
            if (metadata.isEmpty()) {
                return; // track was deleted mid-pipeline; nothing created yet to clean up
            }
            CoverArt coverArt = audioMetadataReader.readArtwork(original);
            CoverArt croppedCover = coverArt == null ? null : CoverImages.cropToSquare(coverArt);
            boolean coverCropped = croppedCover != coverArt;
            String sourceExtension = extensionOf(fileName.get());
            String targetExtension = audioRemuxer.targetExtension(sourceExtension);
            remuxOutput = trackStorageService.newTrackFile(targetExtension);

            // Passed straight to ffmpeg as -metadata flags too (see AudioRemuxer's class doc) —
            // for WAV output that's what actually lands in the RIFF INFO chunk; the jaudiotagger
            // write below only ever reaches the separate ID3 sub-chunk for WAV.
            if (!audioRemuxer.remux(original, sourceExtension, remuxOutput, metadata.get())) {
                fail(trackId, previewFile, remuxOutput, "remux");
                return;
            }
            if (!audioIntegrityValidator.validate(remuxOutput)) {
                fail(trackId, previewFile, remuxOutput, "post-remux validation");
                return;
            }

            try {
                audioMetadataWriter.write(remuxOutput, metadata.get().title(), null, 0, metadata.get().artistNames(),
                        metadata.get().genreNames());
                if (croppedCover != null) {
                    audioMetadataWriter.writeArtwork(remuxOutput, croppedCover.data(), croppedCover.mimeType());
                }
                audioMetadataWriter.writeInternalId(remuxOutput, trackId);
            } catch (AudioMetadataException ex) {
                fail(trackId, previewFile, remuxOutput, "reapplying metadata after remux");
                return;
            }

            boolean remuxCommitted = statusService.completeRemux(trackId, remuxOutput.getName(), targetExtension,
                    remuxOutput.length(), coverCropped);
            if (!remuxCommitted) {
                trackStorageService.delete(remuxOutput);
                return; // track was deleted mid-pipeline
            }
            trackStorageService.delete(original);
            currentFile = remuxOutput;
            remuxOutput = null; // now the track's real file — fail() below must never delete it

            onStep.accept(AnalysisStep.PREVIEW_GENERATION);
            previewFile = trackStorageService.newPreviewFile();
            if (!previewGenerator.generate(currentFile, previewFile)) {
                fail(trackId, previewFile, null, "preview generation");
                return;
            }

            // Normally a BPM/key already on the track (from file tags, an earlier analysis, or set by
            // the user) is kept and only missing values are detected. An explicit re-analysis
            // (redetectBpmAndKey) detects both again and overwrites them.
            int bpm = metadata.get().bpm();
            String key = metadata.get().key();
            boolean needsBpm = redetectBpmAndKey || bpm <= 0;
            boolean needsKey = redetectBpmAndKey || key == null || key.isBlank();

            if (needsBpm || needsKey) {
                // aubio's plain Windows build (and possibly other analysis tools) can't read mp3
                // directly, so decode to a plain WAV once here and hand that to both BPM and key
                // analysis instead of the (already remuxed) track file.
                decodedWav = audioDecoder.decodeToWav(currentFile);
                if (decodedWav == null) {
                    fail(trackId, previewFile, null, "decoding for analysis");
                    return;
                }
            }

            if (needsBpm) {
                onStep.accept(AnalysisStep.BPM_ANALYSIS);
                OptionalInt detectedBpm = bpmAnalyzer.analyze(decodedWav);
                if (detectedBpm.isPresent()) {
                    bpm = detectedBpm.getAsInt();
                } else if (bpm <= 0) {
                    // nothing to fall back on (a failed re-detection keeps the existing value)
                    fail(trackId, previewFile, null, "BPM analysis");
                    return;
                }
            }

            if (needsKey) {
                onStep.accept(AnalysisStep.KEY_ANALYSIS);
                Optional<String> detectedKey = keyAnalyzer.analyze(decodedWav);
                if (detectedKey.isPresent()) {
                    key = detectedKey.get();
                } else if (key == null || key.isBlank()) {
                    // nothing to fall back on (a failed re-detection keeps the existing value)
                    fail(trackId, previewFile, null, "key analysis");
                    return;
                }
            }

            onStep.accept(AnalysisStep.REACTIVITY_ANALYSIS);
            reactivityFile = analyzeReactivity(trackId, previewFile);
            String reactivityFileName = reactivityFile == null ? null : reactivityFile.getName();

            Optional<TrackAnalysisStatusService.ReadyResult> ready = statusService.markReady(trackId,
                    previewFile.getName(), bpm, key, reactivityFileName);
            if (ready.isEmpty()) {
                trackStorageService.deletePreviewByFileName(previewFile.getName());
                trackStorageService.deleteReactivityByFileName(reactivityFileName);
            } else {
                // re-analysis of an already-analyzed track — the old files are now unreferenced
                String previousPreview = ready.get().previousPreviewFileName();
                if (previousPreview != null && !previousPreview.equals(previewFile.getName())) {
                    trackStorageService.deletePreviewByFileName(previousPreview);
                }
                String previousReactivity = ready.get().previousReactivityFileName();
                if (previousReactivity != null && !previousReactivity.equals(reactivityFileName)) {
                    trackStorageService.deleteReactivityByFileName(previousReactivity);
                }
            }
        } catch (Exception ex) {
            log.error("Unexpected error analyzing track {}", trackId, ex);
            if (reactivityFile != null) {
                trackStorageService.deleteReactivityByFileName(reactivityFile.getName());
            }
            fail(trackId, previewFile, remuxOutput, "unexpected error");
        } finally {
            if (decodedWav != null) {
                decodedWav.delete();
            }
        }
    }

    /**
     * Computes the bass reactivity for a just-analysed track (and in the startup backfill for
     * older ones, see {@link #runReactivityBackfill}). Never fails the track: returns null instead.
     */
    private File analyzeReactivity(Long trackId, File preview) {
        File output = trackStorageService.newReactivityFile();
        if (bassReactivityAnalyzer.analyze(preview, output)) {
            return output;
        }
        log.warn("Bass reactivity analysis failed for track {}; it will have no ambient reactivity", trackId);
        trackStorageService.deleteReactivityByFileName(output.getName());
        return null;
    }

    /**
     * Startup backfill for a {@code READY} track analysed before bass reactivity existed: runs only
     * the reactivity step on its existing preview (no remux, preview, BPM or key), and leaves the
     * track's status alone. A no-op if the track no longer needs it. Like {@link #run}, never lets
     * an exception escape.
     */
    void runReactivityBackfill(Long trackId, Consumer<AnalysisStep> onStep) {
        File reactivityFile = null;
        try {
            Optional<String> previewFileName = statusService.findPreviewNeedingReactivity(trackId);
            if (previewFileName.isEmpty() || previewFileName.get() == null) {
                return;
            }
            File preview = trackStorageService.resolvePreview(previewFileName.get());
            if (!preview.exists()) {
                log.warn("Track {} has no preview on disk; skipping bass reactivity backfill", trackId);
                return;
            }

            onStep.accept(AnalysisStep.REACTIVITY_ANALYSIS);
            reactivityFile = analyzeReactivity(trackId, preview);
            if (reactivityFile != null
                    && !statusService.attachReactivity(trackId, previewFileName.get(), reactivityFile.getName())) {
                // re-analysed or deleted meanwhile: this result belongs to nothing any more
                trackStorageService.deleteReactivityByFileName(reactivityFile.getName());
            }
        } catch (Exception ex) {
            log.error("Unexpected error backfilling bass reactivity for track {}", trackId, ex);
            if (reactivityFile != null) {
                trackStorageService.deleteReactivityByFileName(reactivityFile.getName());
            }
        }
    }

    /**
     * @param remuxFile a partially-produced remux output still to be cleaned up — must be {@code
     *     null} once the remux has actually been committed via {@link
     *     TrackAnalysisStatusService#completeRemux}, since after that point it IS the track's file,
     *     not a discardable artifact.
     */
    private void fail(Long trackId, File previewFile, File remuxFile, String stage) {
        log.warn("Analysis failed for track {} during {}", trackId, stage);
        if (previewFile != null) {
            trackStorageService.deletePreviewByFileName(previewFile.getName());
        }
        if (remuxFile != null) {
            trackStorageService.delete(remuxFile);
        }
        statusService.markFailed(trackId);
    }

    private static String extensionOf(String fileName) {
        int dotIndex = fileName.lastIndexOf('.');
        return dotIndex < 0 ? "" : fileName.substring(dotIndex + 1).toLowerCase(Locale.ROOT);
    }
}
