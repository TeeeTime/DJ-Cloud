package de.djcloud.backend.track;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.Arrays;

/**
 * Pre-computed bass reactivity for a track's ambient mode: a sustained bass level over time plus a
 * list of detected kicks/bass hits with their strength. Computed once from the whole track in the
 * analysis pipeline (see {@link BassReactivityAnalyzer}), which beats live in-browser analysis on
 * every point that matters: detection can look ahead as well as back, everything is scaled against
 * the whole track instead of the last second, and smoothing never lags behind the music.
 *
 * <p>Binary format (big-endian), served as-is by {@code GET /api/tracks/{id}/reactivity}:
 * <pre>
 *   4 bytes   magic "DJBR"
 *   u8        format version (1)
 *   u8        sustained values per second
 *   u32       sustained value count
 *   u32       kick count
 *   u8[]      sustained bass level per frame, 0..255
 *   kicks:    u32 time in ms, u8 strength 0..255  (ascending by time)
 * </pre>
 */
record BassReactivity(int framesPerSecond, byte[] sustained, int[] kickTimesMs, byte[] kickStrengths) {

    static final int FORMAT_VERSION = 1;
    private static final byte[] MAGIC = { 'D', 'J', 'B', 'R' };

    /** Analysis hop: energy is measured every 10 ms, which is also the kick timing resolution. */
    private static final int HOPS_PER_SECOND = 100;
    /** Energy window per hop (20 ms), centred on the hop, so a kick's attack is never split badly. */
    private static final double WINDOW_SECONDS = 0.02;
    /** Sustained values are stored at half the hop rate; the frontend interpolates between them. */
    static final int SUSTAINED_PER_SECOND = 50;
    /** Zero-phase smoothing of the sustained level, in hops (~60 ms). */
    private static final double SUSTAINED_SMOOTHING_HOPS = 6;
    /** The sustained level covers this many dB below the track's loud bass sections (like a level meter). */
    private static final double SUSTAINED_RANGE_DB = 30;

    /** Kick novelty compares each hop's log energy with the one this many hops earlier (20 ms). */
    private static final int RISE_LAG_HOPS = 2;
    /** Half-width of the local-maximum test for a kick peak (50 ms either side). */
    private static final int PEAK_HALF_WIDTH_HOPS = 5;
    /** Half-width of the window the adaptive threshold averages over (750 ms either side). */
    private static final int THRESHOLD_HALF_WIDTH_HOPS = 75;
    private static final double THRESHOLD_FACTOR = 1.5;
    /** Minimum log-energy rise (natural log) to count as a kick at all: about +2.6 dB in 20 ms. */
    private static final double MIN_RISE = 0.3;
    /** Hops quieter than this, relative to the track's loud bass sections, never start a kick (-24 dB). */
    private static final double KICK_GATE = 0.063;
    /** Two kicks are at least this far apart: 16th notes at 174 BPM are ~86 ms, kicks never closer. */
    private static final int MIN_KICK_GAP_HOPS = 12;
    /** How far after the steepest rise a kick's peak level is searched (60 ms). */
    private static final int PEAK_SEARCH_HOPS = 6;
    /**
     * Masking: a kick's peak must reach this share of the loudest energy in the {@value
     * #MASK_HOPS} hops before its rise. A kick's decaying tail over a bassline wobbles (e.g. 55 Hz
     * kick + 45 Hz bass beat at 10 Hz), and those wobbles rise sharply but never get near the kick
     * that caused them.
     */
    private static final double MASK_RATIO = 0.8;
    private static final int MASK_HOPS = 15;

    /**
     * @param samples    mono, already low-passed to the bass range, in -1..1
     * @param sampleRate of {@code samples}
     */
    static BassReactivity compute(float[] samples, int sampleRate) {
        double[] energy = hopEnergy(samples, sampleRate);
        int hops = energy.length;
        if (hops == 0) {
            return new BassReactivity(SUSTAINED_PER_SECOND, new byte[0], new int[0], new byte[0]);
        }

        // "Loud bass" reference: the 95th percentile of the non-silent hops' energy. Using a high
        // percentile rather than the max keeps one freak peak from squashing the rest of the track.
        double reference = percentile(Arrays.stream(energy).filter(e -> e > 1e-6).toArray(), 0.95);
        if (reference <= 1e-6) {
            // effectively silent (or no bass at all): nothing to react to
            return new BassReactivity(SUSTAINED_PER_SECOND, new byte[hops / 2], new int[0], new byte[0]);
        }

        byte[] sustained = sustained(energy, reference);
        return detectKicks(energy, reference, sustained);
    }

    /** RMS energy of the bass signal per 10 ms hop, over a 20 ms window centred on the hop. */
    private static double[] hopEnergy(float[] samples, int sampleRate) {
        int hopSize = sampleRate / HOPS_PER_SECOND;
        int halfWindow = (int) Math.round(WINDOW_SECONDS * sampleRate / 2);
        int hops = hopSize == 0 ? 0 : samples.length / hopSize;
        double[] energy = new double[hops];
        for (int h = 0; h < hops; h++) {
            int center = h * hopSize + hopSize / 2;
            int from = Math.max(0, center - halfWindow);
            int to = Math.min(samples.length, center + halfWindow);
            double sumSq = 0;
            for (int i = from; i < to; i++) {
                sumSq += (double) samples[i] * samples[i];
            }
            energy[h] = to > from ? Math.sqrt(sumSq / (to - from)) : 0;
        }
        return energy;
    }

    /**
     * Sustained bass level: zero-phase smoothed (one-pole forwards, then backwards, so it neither
     * lags nor leads the music), mapped onto a dB scale relative to the reference, then stored at
     * {@link #SUSTAINED_PER_SECOND}.
     */
    private static byte[] sustained(double[] energy, double reference) {
        double alpha = 1 - Math.exp(-1 / SUSTAINED_SMOOTHING_HOPS);
        double[] smooth = energy.clone();
        for (int i = 1; i < smooth.length; i++) {
            smooth[i] = smooth[i - 1] + (smooth[i] - smooth[i - 1]) * alpha;
        }
        for (int i = smooth.length - 2; i >= 0; i--) {
            smooth[i] = smooth[i + 1] + (smooth[i] - smooth[i + 1]) * alpha;
        }

        int step = HOPS_PER_SECOND / SUSTAINED_PER_SECOND;
        byte[] out = new byte[smooth.length / step];
        for (int i = 0; i < out.length; i++) {
            double value = (smooth[i * step] + smooth[i * step + step - 1]) / 2;
            double db = 20 * Math.log10(Math.max(value, 1e-9) / reference);
            out[i] = toUnsignedByte(1 + db / SUSTAINED_RANGE_DB);
        }
        return out;
    }

    /**
     * Kicks are sharp rises in bass energy. Novelty = how much the log energy rose over the last
     * 20 ms (only rises count). A hop is a kick when its novelty is a local maximum, clearly above
     * the average novelty of the surrounding 1.5 s (looking both ways, which live analysis can't),
     * the bass there isn't near-silent, it isn't just the wobbling tail of the previous kick (see
     * {@link #MASK_RATIO}), and the previous kick is far enough back. Strength = how
     * far the energy jumped from just before the rise to its peak just after, relative to the
     * track's typical (90th percentile) kick, so every track uses the full range.
     */
    private static BassReactivity detectKicks(double[] energy, double reference, byte[] sustained) {
        int hops = energy.length;
        double[] logEnergy = new double[hops];
        for (int i = 0; i < hops; i++) {
            logEnergy[i] = Math.log(energy[i] + reference * 1e-3);
        }
        double[] novelty = new double[hops];
        for (int i = RISE_LAG_HOPS; i < hops; i++) {
            novelty[i] = Math.max(0, logEnergy[i] - logEnergy[i - RISE_LAG_HOPS]);
        }

        double[] prefix = new double[hops + 1];
        for (int i = 0; i < hops; i++) {
            prefix[i + 1] = prefix[i] + novelty[i];
        }

        int[] times = new int[hops];
        double[] jumps = new double[hops];
        int count = 0;
        int lastKick = Integer.MIN_VALUE / 2;
        for (int i = RISE_LAG_HOPS; i < hops; i++) {
            double n = novelty[i];
            if (n < MIN_RISE || i - lastKick < MIN_KICK_GAP_HOPS) {
                continue;
            }
            int from = Math.max(0, i - THRESHOLD_HALF_WIDTH_HOPS);
            int to = Math.min(hops, i + THRESHOLD_HALF_WIDTH_HOPS + 1);
            double localMean = (prefix[to] - prefix[from]) / (to - from);
            if (n < localMean * THRESHOLD_FACTOR || !isLocalMax(novelty, i)) {
                continue;
            }

            double before = energy[Math.max(0, i - RISE_LAG_HOPS - 1)];
            double peak = 0;
            for (int j = i; j < Math.min(hops, i + PEAK_SEARCH_HOPS + 1); j++) {
                peak = Math.max(peak, energy[j]);
            }
            if (peak < reference * KICK_GATE || peak < MASK_RATIO * recentMax(energy, i - RISE_LAG_HOPS)) {
                continue;
            }

            // the kick starts where the rise starts, not at its steepest point
            times[count] = (i - RISE_LAG_HOPS / 2) * (1000 / HOPS_PER_SECOND);
            jumps[count] = peak - before;
            count++;
            lastKick = i;
        }

        int[] kickTimes = Arrays.copyOf(times, count);
        byte[] strengths = new byte[count];
        if (count > 0) {
            double typical = percentile(Arrays.copyOf(jumps, count), 0.9);
            for (int k = 0; k < count; k++) {
                strengths[k] = toUnsignedByte(typical > 0 ? jumps[k] / typical : 1);
            }
        }
        return new BassReactivity(SUSTAINED_PER_SECOND, sustained, kickTimes, strengths);
    }

    /** Loudest energy in the {@link #MASK_HOPS} hops before {@code riseStart}. */
    private static double recentMax(double[] energy, int riseStart) {
        double max = 0;
        for (int j = Math.max(0, riseStart - MASK_HOPS); j < riseStart; j++) {
            max = Math.max(max, energy[j]);
        }
        return max;
    }

    private static boolean isLocalMax(double[] values, int index) {
        int from = Math.max(0, index - PEAK_HALF_WIDTH_HOPS);
        int to = Math.min(values.length - 1, index + PEAK_HALF_WIDTH_HOPS);
        for (int j = from; j <= to; j++) {
            // ties resolve to the earliest hop, so a flat-topped peak yields exactly one kick
            if (values[j] > values[index] || (values[j] == values[index] && j < index)) {
                return false;
            }
        }
        return true;
    }

    private static double percentile(double[] values, double p) {
        if (values.length == 0) {
            return 0;
        }
        double[] sorted = values.clone();
        Arrays.sort(sorted);
        return sorted[(int) Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
    }

    private static byte toUnsignedByte(double unit) {
        return (byte) Math.round(Math.min(1, Math.max(0, unit)) * 255);
    }

    byte[] encode() {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(14 + sustained.length + kickTimesMs.length * 5);
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            out.write(MAGIC);
            out.writeByte(FORMAT_VERSION);
            out.writeByte(framesPerSecond);
            out.writeInt(sustained.length);
            out.writeInt(kickTimesMs.length);
            out.write(sustained);
            for (int k = 0; k < kickTimesMs.length; k++) {
                out.writeInt(kickTimesMs[k]);
                out.writeByte(kickStrengths[k]);
            }
        } catch (IOException ex) {
            throw new UncheckedIOException(ex); // can't happen for an in-memory stream
        }
        return bytes.toByteArray();
    }

    static BassReactivity decode(byte[] data) throws IOException {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(data))) {
            byte[] magic = in.readNBytes(4);
            if (!Arrays.equals(magic, MAGIC) || in.readUnsignedByte() != FORMAT_VERSION) {
                throw new IOException("Not a version " + FORMAT_VERSION + " bass reactivity file");
            }
            int framesPerSecond = in.readUnsignedByte();
            byte[] sustained = new byte[in.readInt()];
            int kicks = in.readInt();
            in.readFully(sustained);
            int[] times = new int[kicks];
            byte[] strengths = new byte[kicks];
            for (int k = 0; k < kicks; k++) {
                times[k] = in.readInt();
                strengths[k] = in.readByte();
            }
            return new BassReactivity(framesPerSecond, sustained, times, strengths);
        }
    }
}
