package de.djcloud.backend.track;

import java.io.File;
import java.util.List;
import java.util.Optional;

import org.springframework.stereotype.Service;

import de.djcloud.backend.track.WaveformAnalyzer.WaveformResult;
import lombok.RequiredArgsConstructor;

/**
 * Provides waveform peaks and drop-start timestamps for tracks, computing and caching them lazily
 * on first access for tracks ingested before waveform analysis existed.
 *
 * <p>Intentionally NOT {@code @Transactional} at the class level: ffmpeg runs outside any database
 * transaction so SQLite's single connection is never held while decoding audio.
 */
@Service
@RequiredArgsConstructor
public class TrackWaveformService {

    private final TrackAnalysisStatusService statusService;
    private final TrackStorageService trackStorageService;
    private final WaveformAnalyzer waveformAnalyzer;

    public Optional<WaveformResult> getOrCompute(Long trackId) {
        Optional<TrackAnalysisStatusService.WaveformSource> sourceOpt = statusService.findWaveformSource(trackId);
        if (sourceOpt.isEmpty()) {
            return Optional.empty();
        }
        TrackAnalysisStatusService.WaveformSource source = sourceOpt.get();

        List<Integer> cached = WaveformAnalyzer.decodePeaks(source.waveformPeaks());
        if (cached != null && source.dropStartRatio() != null) {
            return Optional.of(new WaveformResult(cached, source.dropStartRatio()));
        }

        File audioFile = resolveAudioFile(source);
        if (audioFile == null) {
            return Optional.empty();
        }

        Optional<WaveformResult> computed = waveformAnalyzer.analyze(audioFile);
        computed.ifPresent(result -> statusService.saveWaveform(
                trackId, WaveformAnalyzer.encodePeaks(result.peaks()), result.dropStartRatio()));
        return computed;
    }

    private File resolveAudioFile(TrackAnalysisStatusService.WaveformSource source) {
        if (source.previewFileName() != null) {
            File preview = trackStorageService.resolvePreview(source.previewFileName());
            if (preview.isFile()) {
                return preview;
            }
        }
        if (source.fileName() != null) {
            File original = trackStorageService.resolve(source.fileName());
            if (original.isFile()) {
                return original;
            }
        }
        return null;
    }
}
