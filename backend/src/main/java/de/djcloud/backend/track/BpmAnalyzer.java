package de.djcloud.backend.track;

import java.io.File;
import java.time.Duration;
import java.util.List;
import java.util.Objects;
import java.util.OptionalDouble;
import java.util.OptionalInt;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import de.djcloud.backend.track.ExternalProcessRunner.ProcessResult;
import lombok.RequiredArgsConstructor;

/**
 * Detects a track's BPM via the {@code aubiotrack} CLI (one of the command-line tools bundled with
 * aubio's precompiled binaries — see the "aubio" example programs). Run as {@code aubiotrack -i
 * <file>}, it prints one detected beat timestamp per line, in seconds (aubio's default {@code
 * --time-format}). The tempo comes from the dominant gap between those beats (see
 * {@link BpmEstimator}), then is halved/doubled into the configured BPM range. This parsing is
 * intentionally isolated here so it's easy to adjust if a different aubio build/tool is used
 * instead.
 */
@Component
@RequiredArgsConstructor
class BpmAnalyzer {

    private final ExternalProcessRunner processRunner;

    @Value("${app.analysis.bpm.command}")
    private String aubioCommand;

    @Value("${app.analysis.process-timeout-seconds}")
    private long timeoutSeconds;

    /**
     * aubio's analysis hop in samples. Beat positions (and so the tempo) are quantised to this:
     * aubio's default of 512 samples (~11.6 ms) can only express e.g. 172.3 or 178.2 BPM around
     * drum & bass, never 174. 128 gets within ~0.1 BPM.
     */
    @Value("${app.analysis.bpm.hop-size:128}")
    private int hopSize;

    @Value("${app.analysis.bpm.min-bpm:70}")
    private double minBpm;

    @Value("${app.analysis.bpm.max-bpm:200}")
    private double maxBpm;

    OptionalInt analyze(File input) {
        List<String> command = List.of(aubioCommand, "-i", input.getAbsolutePath(),
                "-H", String.valueOf(hopSize), "-B", String.valueOf(hopSize * 4));

        ProcessResult result = processRunner.run(command, Duration.ofSeconds(timeoutSeconds));
        if (!result.success()) {
            return OptionalInt.empty();
        }

        return parseBpm(result.output(), minBpm, maxBpm);
    }

    static OptionalInt parseBpm(String output, double minBpm, double maxBpm) {
        List<Double> beatTimes = output.lines()
                .map(String::trim)
                .filter(line -> !line.isEmpty())
                .map(BpmAnalyzer::parseDoubleOrNull)
                .filter(Objects::nonNull)
                .toList();

        OptionalDouble bpm = BpmEstimator.estimate(beatTimes);
        if (bpm.isEmpty()) {
            return OptionalInt.empty();
        }
        return OptionalInt.of((int) Math.round(BpmEstimator.fold(bpm.getAsDouble(), minBpm, maxBpm)));
    }

    private static Double parseDoubleOrNull(String value) {
        try {
            return Double.parseDouble(value);
        } catch (NumberFormatException ex) {
            return null;
        }
    }
}
