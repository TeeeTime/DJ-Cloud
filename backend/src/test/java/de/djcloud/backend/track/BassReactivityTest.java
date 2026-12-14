package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

import org.junit.jupiter.api.Test;

/** Covers {@link BassReactivity}'s kick detection and sustained level on synthetic bass signals. */
class BassReactivityTest {

    private static final int RATE = 8000;

    /** Adds a decaying 55 Hz "kick" starting at {@code startMs}. */
    private static void addKick(float[] samples, int startMs, double amplitude) {
        int start = startMs * RATE / 1000;
        for (int i = 0; i < RATE / 4 && start + i < samples.length; i++) {
            double t = (double) i / RATE;
            samples[start + i] += (float) (amplitude * Math.exp(-t / 0.08) * Math.sin(2 * Math.PI * 55 * t));
        }
    }

    private static float[] silence(int seconds) {
        return new float[seconds * RATE];
    }

    @Test
    void detectsEveryKickOfA120BpmPatternAtTheRightTime() {
        float[] samples = silence(10);
        Random noise = new Random(1);
        for (int i = 0; i < samples.length; i++) {
            samples[i] = (float) (noise.nextGaussian() * 0.002);
        }
        List<Integer> expected = new ArrayList<>();
        for (int ms = 1000; ms < 9500; ms += 500) {
            addKick(samples, ms, 0.8);
            expected.add(ms);
        }

        BassReactivity result = BassReactivity.compute(samples, RATE);

        assertThat(result.kickTimesMs()).hasSize(expected.size());
        for (int k = 0; k < expected.size(); k++) {
            assertThat(result.kickTimesMs()[k]).isBetween(expected.get(k) - 20, expected.get(k) + 20);
        }
    }

    @Test
    void louderKicksGetHigherStrength() {
        float[] samples = silence(10);
        for (int ms = 1000, i = 0; ms < 9500; ms += 500, i++) {
            addKick(samples, ms, i % 2 == 0 ? 0.9 : 0.25);
        }

        BassReactivity result = BassReactivity.compute(samples, RATE);

        assertThat(result.kickTimesMs()).hasSize(17);
        int strong = Byte.toUnsignedInt(result.kickStrengths()[0]);
        int weak = Byte.toUnsignedInt(result.kickStrengths()[1]);
        assertThat(strong).isGreaterThan(weak * 2);
        assertThat(strong).isGreaterThan(200);
    }

    @Test
    void kicksOverAContinuousBasslineAreStillFound() {
        float[] samples = silence(8);
        for (int i = 0; i < samples.length; i++) {
            double t = (double) i / RATE;
            double fadeIn = Math.min(1, t / 0.5); // no artificial "kick" at the very start
            samples[i] = (float) (0.15 * fadeIn * Math.sin(2 * Math.PI * 45 * t));
        }
        for (int ms = 1000; ms < 7500; ms += 500) {
            addKick(samples, ms, 0.8);
        }

        BassReactivity result = BassReactivity.compute(samples, RATE);

        assertThat(result.kickTimesMs()).hasSize(13);
        // the bassline keeps the sustained level well up between the kicks
        int between = Byte.toUnsignedInt(result.sustained()[(1250 * BassReactivity.SUSTAINED_PER_SECOND) / 1000]);
        assertThat(between).isGreaterThan(100);
    }

    @Test
    void silenceHasNoKicksAndZeroSustainedLevel() {
        BassReactivity result = BassReactivity.compute(silence(5), RATE);

        assertThat(result.kickTimesMs()).isEmpty();
        assertThat(result.sustained()).hasSize(5 * BassReactivity.SUSTAINED_PER_SECOND);
        for (byte value : result.sustained()) {
            assertThat(value).isZero();
        }
    }

    @Test
    void sustainedLevelIsHighDuringKicksAndLowInTheBreakdown() {
        float[] samples = silence(10);
        for (int ms = 500; ms < 5000; ms += 500) {
            addKick(samples, ms, 0.8);
        }

        BassReactivity result = BassReactivity.compute(samples, RATE);

        int fps = BassReactivity.SUSTAINED_PER_SECOND;
        int onKick = Byte.toUnsignedInt(result.sustained()[(2000 + 30) * fps / 1000]);
        int breakdown = Byte.toUnsignedInt(result.sustained()[8000 * fps / 1000]);
        assertThat(onKick).isGreaterThan(170);
        assertThat(breakdown).isZero();
    }

    @Test
    void encodeDecodeRoundTrip() throws IOException {
        BassReactivity original = new BassReactivity(50, new byte[] { 0, 10, (byte) 200, (byte) 255 },
                new int[] { 120, 620, 3_600_000 }, new byte[] { (byte) 255, 40, 0 });

        BassReactivity decoded = BassReactivity.decode(original.encode());

        assertThat(decoded.framesPerSecond()).isEqualTo(50);
        assertThat(decoded.sustained()).containsExactly(original.sustained());
        assertThat(decoded.kickTimesMs()).containsExactly(original.kickTimesMs());
        assertThat(decoded.kickStrengths()).containsExactly(original.kickStrengths());
        assertThat(original.encode()).hasSize(14 + 4 + 3 * 5);
    }

    @Test
    void decodeRejectsForeignData() {
        assertThatThrownBy(() -> BassReactivity.decode(new byte[] { 'R', 'I', 'F', 'F', 1, 50, 0, 0, 0, 0, 0, 0, 0, 0 }))
                .isInstanceOf(IOException.class);
    }
}
