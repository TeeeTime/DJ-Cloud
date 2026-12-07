package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;

class BpmEstimatorTest {

    /** Beats at {@code bpm} from {@code from} to {@code to} seconds. */
    private static List<Double> beats(double bpm, double from, double to) {
        List<Double> result = new ArrayList<>();
        double period = 60.0 / bpm;
        for (double t = from; t < to; t += period) {
            result.add(t);
        }
        return result;
    }

    /** The old span-average formula, for comparison. */
    private static double spanAverage(List<Double> beats) {
        return 60.0 * (beats.size() - 1) / (beats.get(beats.size() - 1) - beats.get(0));
    }

    @Test
    void steadyTempo() {
        assertThat(BpmEstimator.estimate(beats(128, 0.5, 180)).getAsDouble()).isCloseTo(128, within(0.05));
    }

    @Test
    void longBeatlessBreakdownNoLongerDragsTheTempoDown() {
        // 150 BPM, beats missing for 70s in the middle of a 4.5 min track.
        List<Double> beats = new ArrayList<>(beats(150, 1, 100));
        double phase = 100 + 0.17; // the beat may resume off the old phase
        beats.addAll(beats(150, 170 + phase - 100, 270));

        assertThat(spanAverage(beats)).isLessThan(115); // what the old code reported
        assertThat(BpmEstimator.estimate(beats).getAsDouble()).isCloseTo(150, within(0.05));
    }

    @Test
    void junkBeatsInABreakdownAreIgnored() {
        Random random = new Random(42);
        List<Double> beats = new ArrayList<>(beats(140, 0, 90));
        double t = 90;
        while (t < 130) { // tracker guessing through a breakdown at random intervals
            t += 0.3 + random.nextDouble() * 1.2;
            beats.add(t);
        }
        beats.addAll(beats(140, 131, 240));

        assertThat(BpmEstimator.estimate(beats).getAsDouble()).isCloseTo(140, within(0.1));
    }

    @Test
    void missedBeatsCountAsBeatsNotASlowerTempo() {
        List<Double> all = beats(174, 0, 200);
        List<Double> beats = new ArrayList<>();
        for (int i = 0; i < all.size(); i++) {
            if (i % 7 != 3 && i % 11 != 5) {
                beats.add(all.get(i));
            }
        }
        assertThat(BpmEstimator.estimate(beats).getAsDouble()).isCloseTo(174, within(0.05));
    }

    @Test
    void timingJitterAveragesOut() {
        Random random = new Random(7);
        List<Double> beats = beats(124, 0, 240).stream()
                .map(b -> b + (random.nextDouble() - 0.5) * 0.02) // +-10 ms
                .collect(Collectors.toList());
        assertThat(BpmEstimator.estimate(beats).getAsDouble()).isCloseTo(124, within(0.1));
    }

    @Test
    void tooFewBeatsGiveNoTempo() {
        assertThat(BpmEstimator.estimate(List.of(1.0))).isEmpty();
        assertThat(BpmEstimator.estimate(List.of(1.0, 50.0))).isEmpty(); // gap too long to be a beat
    }

    @Test
    void foldHalvesAndDoublesIntoRange() {
        assertThat(BpmEstimator.fold(64, 70, 200)).isEqualTo(128);
        assertThat(BpmEstimator.fold(260, 70, 200)).isEqualTo(130);
        assertThat(BpmEstimator.fold(190, 70, 200)).isEqualTo(190);
        assertThat(BpmEstimator.fold(87, 70, 200)).isEqualTo(87); // ambiguous: left alone
        assertThat(BpmEstimator.fold(87, 88, 176)).isEqualTo(174); // narrower range resolves it
    }

    @Test
    void parseBpmReadsAubioOutputAndSkipsJunkLines() {
        String output = beats(64, 0.3, 120).stream().map(String::valueOf).collect(Collectors.joining("\n"))
                + "\nsome warning line\n\n";
        assertThat(BpmAnalyzer.parseBpm(output, 70, 200)).hasValue(128);
    }
}
