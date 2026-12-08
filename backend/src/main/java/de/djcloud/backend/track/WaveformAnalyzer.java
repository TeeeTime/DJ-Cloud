package de.djcloud.backend.track;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import lombok.extern.slf4j.Slf4j;

/**
 * Extracts a compact 96-bar waveform envelope and estimates the highest-energy 30-second snippet
 * start point ("drop") by streaming low-rate mono PCM from {@code ffmpeg}. Best-effort: any I/O,
 * missing-binary, or decoding error returns {@link Optional#empty()} and never fails track
 * ingestion.
 */
@Component
@Slf4j
public class WaveformAnalyzer {

    public static final int BAR_COUNT = 96;
    private static final int SAMPLE_RATE = 4000;
    private static final double FRAME_SECONDS = 0.25;
    private static final int SAMPLES_PER_FRAME = (int) (SAMPLE_RATE * FRAME_SECONDS);
    private static final double SNIPPET_SECONDS = 30.0;
    private static final long TIMEOUT_SECONDS = 30L;

    public record WaveformResult(List<Integer> peaks, double dropStartRatio) {
    }

    @Value("${app.analysis.ffmpeg-command:ffmpeg}")
    private String ffmpegCommand = "ffmpeg";

    public Optional<WaveformResult> analyze(File audioFile) {
        if (audioFile == null || !audioFile.isFile()) {
            return Optional.empty();
        }

        List<String> command = List.of(
                ffmpegCommand,
                "-v", "error",
                "-i", audioFile.getAbsolutePath(),
                "-vn",
                "-ac", "1",
                "-ar", String.valueOf(SAMPLE_RATE),
                "-f", "s16le",
                "-");

        Process process;
        try {
            process = new ProcessBuilder(command).start();
        } catch (IOException ex) {
            log.debug("Could not start ffmpeg for waveform analysis of {}: {}", audioFile.getName(), ex.getMessage());
            return Optional.empty();
        }

        // Drain stderr on a daemon thread so ffmpeg can never block on a full error buffer.
        Thread stderrDrainer = new Thread(() -> {
            try (InputStream err = process.getErrorStream()) {
                err.transferTo(java.io.OutputStream.nullOutputStream());
            } catch (IOException ignored) {
            }
        }, "waveform-ffmpeg-stderr");
        stderrDrainer.setDaemon(true);
        stderrDrainer.start();

        List<Double> frameRms = new ArrayList<>(1024);
        try (InputStream out = process.getInputStream()) {
            byte[] buf = new byte[8192];
            long sumSquares = 0;
            int samplesInFrame = 0;
            int pendingByte = -1;

            int read;
            while ((read = out.read(buf)) != -1) {
                int i = 0;
                if (pendingByte != -1 && read > 0) {
                    short sample = (short) ((pendingByte & 0xFF) | (buf[0] << 8));
                    sumSquares += (long) sample * sample;
                    samplesInFrame++;
                    if (samplesInFrame >= SAMPLES_PER_FRAME) {
                        frameRms.add(Math.sqrt((double) sumSquares / samplesInFrame) / 32768.0);
                        sumSquares = 0;
                        samplesInFrame = 0;
                    }
                    pendingByte = -1;
                    i = 1;
                }
                while (i + 1 < read) {
                    short sample = (short) ((buf[i] & 0xFF) | (buf[i + 1] << 8));
                    sumSquares += (long) sample * sample;
                    samplesInFrame++;
                    if (samplesInFrame >= SAMPLES_PER_FRAME) {
                        frameRms.add(Math.sqrt((double) sumSquares / samplesInFrame) / 32768.0);
                        sumSquares = 0;
                        samplesInFrame = 0;
                    }
                    i += 2;
                }
                if (i < read) {
                    pendingByte = buf[i] & 0xFF;
                }
            }
            if (samplesInFrame > 0) {
                frameRms.add(Math.sqrt((double) sumSquares / samplesInFrame) / 32768.0);
            }
        } catch (IOException ex) {
            process.destroyForcibly();
            log.debug("Failed reading PCM stream for {}: {}", audioFile.getName(), ex.getMessage());
            return Optional.empty();
        }

        boolean finished;
        try {
            finished = process.waitFor(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            process.destroyForcibly();
            return Optional.empty();
        }
        if (!finished) {
            process.destroyForcibly();
            log.debug("Waveform ffmpeg timed out for {}", audioFile.getName());
            return Optional.empty();
        }
        if (process.exitValue() != 0 || frameRms.isEmpty()) {
            return Optional.empty();
        }

        double[] rms = new double[frameRms.size()];
        for (int i = 0; i < frameRms.size(); i++) {
            rms[i] = frameRms.get(i);
        }
        return Optional.of(computeFromFrames(rms, FRAME_SECONDS));
    }

    /**
     * Pure computation from per-frame RMS values so waveform scaling and drop detection can be unit
     * tested deterministically without invoking ffmpeg.
     */
    static WaveformResult computeFromFrames(double[] frameRms, double frameSeconds) {
        int n = frameRms.length;
        if (n == 0) {
            List<Integer> flat = new ArrayList<>(BAR_COUNT);
            for (int i = 0; i < BAR_COUNT; i++) {
                flat.add(0);
            }
            return new WaveformResult(flat, 0.35);
        }

        // 1. Downsample into BAR_COUNT buckets, blending peak & mean so beat structure stays crisp.
        double[] rawBars = new double[BAR_COUNT];
        for (int b = 0; b < BAR_COUNT; b++) {
            int start = (int) Math.floor((double) b * n / BAR_COUNT);
            int end = (int) Math.floor((double) (b + 1) * n / BAR_COUNT);
            if (end <= start) {
                end = Math.min(n, start + 1);
            }
            double sum = 0;
            double max = 0;
            for (int i = start; i < end; i++) {
                double v = frameRms[i];
                sum += v;
                if (v > max) {
                    max = v;
                }
            }
            double mean = sum / (end - start);
            rawBars[b] = mean * 0.65 + max * 0.35;
        }

        // Normalize against the 98th percentile so a single mastering transient doesn't flatten the waveform.
        double[] sorted = rawBars.clone();
        Arrays.sort(sorted);
        double ref = sorted[Math.min(BAR_COUNT - 1, (int) Math.floor(BAR_COUNT * 0.98))];
        if (ref < 1e-6) {
            ref = sorted[BAR_COUNT - 1];
        }

        List<Integer> peaks = new ArrayList<>(BAR_COUNT);
        for (int b = 0; b < BAR_COUNT; b++) {
            if (ref < 1e-6 || rawBars[b] < 1e-5) {
                peaks.add(0);
            } else {
                double norm = Math.min(1.0, rawBars[b] / ref);
                int scaled = (int) Math.round(Math.pow(norm, 0.82) * 100.0);
                peaks.add(Math.max(5, Math.min(100, scaled)));
            }
        }

        // 2. Drop / high-energy window detection across the body of the track [15%..78%].
        double totalSeconds = n * frameSeconds;
        double dropStartRatio = 0.35;
        if (totalSeconds <= SNIPPET_SECONDS + 5.0) {
            dropStartRatio = totalSeconds > 15.0 ? 0.15 : 0.0;
        } else {
            double[] prefix = new double[n + 1];
            for (int i = 0; i < n; i++) {
                prefix[i + 1] = prefix[i] + frameRms[i];
            }

            int windowFrames = Math.max(1, (int) Math.round(SNIPPET_SECONDS / frameSeconds));
            int priorFrames = Math.max(1, (int) Math.round(4.0 / frameSeconds));
            int minStart = Math.max(0, (int) Math.floor(n * 0.15));
            int maxStart = Math.min(n - windowFrames, (int) Math.floor(n * 0.78));

            if (maxStart >= minStart) {
                int bestStart = minStart;
                double bestScore = -1.0;

                for (int s = minStart; s <= maxStart; s++) {
                    double windowMean = (prefix[s + windowFrames] - prefix[s]) / windowFrames;
                    int pStart = Math.max(0, s - priorFrames);
                    int pLen = s - pStart;
                    double priorMean = pLen > 0 ? (prefix[s] - prefix[pStart]) / pLen : windowMean;
                    // Reward sustained high energy plus a sharp lift from a preceding breakdown/build-up.
                    double lift = Math.max(0.0, windowMean - priorMean);
                    double score = windowMean + lift * 0.35;
                    if (score > bestScore) {
                        bestScore = score;
                        bestStart = s;
                    }
                }
                dropStartRatio = Math.max(0.15, Math.min(0.78, (double) bestStart / n));
            }
        }

        // Round to 3 decimals for clean storage.
        dropStartRatio = Math.round(dropStartRatio * 1000.0) / 1000.0;
        return new WaveformResult(peaks, dropStartRatio);
    }

    public static String encodePeaks(List<Integer> peaks) {
        if (peaks == null || peaks.isEmpty()) {
            return null;
        }
        StringBuilder sb = new StringBuilder(peaks.size() * 3);
        for (int i = 0; i < peaks.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append(peaks.get(i));
        }
        return sb.toString();
    }

    public static List<Integer> decodePeaks(String encoded) {
        if (encoded == null || encoded.isBlank()) {
            return null;
        }
        String[] parts = encoded.split(",");
        List<Integer> peaks = new ArrayList<>(parts.length);
        for (String part : parts) {
            try {
                int val = Integer.parseInt(part.trim());
                peaks.add(Math.max(0, Math.min(100, val)));
            } catch (NumberFormatException ex) {
                return null;
            }
        }
        return peaks.isEmpty() ? null : peaks;
    }
}
