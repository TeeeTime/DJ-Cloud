package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.Test;

class WaveformAnalyzerTest {

    @Test
    void detectsDropAfterBreakdownAndNormalizesPeaks() {
        // 240 seconds @ 0.25s/frame = 960 frames.
        // Intro (0..200): low energy 0.15
        // Breakdown (200..360): quiet 0.08
        // Drop (360..560, i.e. 37.5%..58.3%): high energy 0.90
        // Outro (560..960): medium-low 0.25
        double[] frames = new double[960];
        for (int i = 0; i < frames.length; i++) {
            if (i < 200) {
                frames[i] = 0.15;
            } else if (i < 360) {
                frames[i] = 0.08;
            } else if (i < 560) {
                frames[i] = 0.90;
            } else {
                frames[i] = 0.25;
            }
        }

        WaveformAnalyzer.WaveformResult result = WaveformAnalyzer.computeFromFrames(frames, 0.25);

        assertThat(result.peaks()).hasSize(WaveformAnalyzer.BAR_COUNT);
        assertThat(result.peaks()).allSatisfy(p -> assertThat(p).isBetween(0, 100));
        // Drop starts at frame 360 / 960 = 0.375
        assertThat(result.dropStartRatio()).isBetween(0.35, 0.42);
    }

    @Test
    void encodeAndDecodeRoundTrip() {
        List<Integer> original = List.of(0, 12, 45, 99, 100);
        String encoded = WaveformAnalyzer.encodePeaks(original);
        assertThat(encoded).isEqualTo("0,12,45,99,100");
        assertThat(WaveformAnalyzer.decodePeaks(encoded)).containsExactlyElementsOf(original);
        assertThat(WaveformAnalyzer.decodePeaks("not-numbers")).isNull();
        assertThat(WaveformAnalyzer.decodePeaks(null)).isNull();
    }
}
