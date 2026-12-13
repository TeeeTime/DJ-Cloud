package de.djcloud.backend.track;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;
import java.nio.file.Files;
import java.time.Duration;
import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import de.djcloud.backend.track.ExternalProcessRunner.ProcessResult;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Produces a track's {@link BassReactivity} file for ambient mode. Analyses the generated
 * streaming preview rather than the original, so the timing matches exactly what the browser plays
 * (ffmpeg honours the mp3's encoder-delay/padding info the same way browsers do).
 *
 * <p>ffmpeg does the signal prep: two cascaded low-passes at {@value #LOWPASS_HZ} Hz isolate the
 * kick/bass range, then it downmixes to mono and resamples to {@value #SAMPLE_RATE} Hz (plenty for
 * content below 150 Hz). The raw 16-bit samples go to a temp file because {@link
 * ExternalProcessRunner} captures output as text. A 6-minute track is ~5.8 MB of samples there.
 */
@Component
@RequiredArgsConstructor
@Slf4j
class BassReactivityAnalyzer {

    private static final int SAMPLE_RATE = 8000;
    private static final int LOWPASS_HZ = 150;

    private final ExternalProcessRunner processRunner;

    @Value("${app.analysis.ffmpeg-command}")
    private String ffmpegCommand;

    @Value("${app.analysis.process-timeout-seconds}")
    private long timeoutSeconds;

    /** Writes the encoded reactivity data to {@code output}. Returns false on any failure. */
    boolean analyze(File preview, File output) {
        File raw;
        try {
            raw = File.createTempFile("track-reactivity-", ".pcm");
        } catch (IOException ex) {
            log.warn("Could not create temp file for bass reactivity analysis", ex);
            return false;
        }

        try {
            List<String> command = List.of(ffmpegCommand, "-y", "-i", preview.getAbsolutePath(), "-vn",
                    "-af", "lowpass=f=" + LOWPASS_HZ + ",lowpass=f=" + LOWPASS_HZ,
                    "-ac", "1", "-ar", String.valueOf(SAMPLE_RATE), "-f", "s16le", raw.getAbsolutePath());
            ProcessResult result = processRunner.run(command, Duration.ofSeconds(timeoutSeconds));
            if (!result.success()) {
                log.warn("ffmpeg failed decoding {} for bass reactivity: {}", preview, result.output());
                return false;
            }

            BassReactivity reactivity = BassReactivity.compute(readSamples(raw), SAMPLE_RATE);
            Files.write(output.toPath(), reactivity.encode());
            return true;
        } catch (IOException ex) {
            log.warn("Bass reactivity analysis failed for {}", preview, ex);
            return false;
        } finally {
            raw.delete();
        }
    }

    private static float[] readSamples(File raw) throws IOException {
        ShortBuffer pcm = ByteBuffer.wrap(Files.readAllBytes(raw.toPath()))
                .order(ByteOrder.LITTLE_ENDIAN)
                .asShortBuffer();
        float[] samples = new float[pcm.remaining()];
        for (int i = 0; i < samples.length; i++) {
            samples[i] = pcm.get(i) / 32768f;
        }
        return samples;
    }
}
