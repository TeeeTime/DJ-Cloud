package de.djcloud.backend.track;

import java.util.ArrayList;
import java.util.List;
import java.util.OptionalDouble;

/**
 * Turns a list of detected beat times into a tempo, driven by the <em>dominant</em> gap between
 * beats rather than an average over the whole track.
 *
 * <p>The old approach, {@code (beats - 1) / (lastBeat - firstBeat)}, let a single long breakdown
 * (where the beat tracker reports no beats) drag the tempo down: a 150 BPM track with a quarter of
 * its span beatless came out around 110. Here:
 * <ol>
 * <li>Every gap between consecutive beats goes into a histogram of {@link #BIN_SECONDS}-wide bins;
 * the tallest bin (counting its neighbours, so a tempo sitting on a bin edge isn't split) is the
 * dominant gap. Breakdown gaps land in their own bins and don't matter.</li>
 * <li>Beats are then chained into runs: a gap that is close to 1x, 2x or 3x the dominant gap
 * continues the run (2x/3x = missed beats), anything else starts a new run.</li>
 * <li>One straight line is fitted through every run's beat times against beat number, with a
 * separate offset per run (the beat phase may shift across a break). Its slope is the precise beat
 * period, so the tempo reflects the whole track's grid instead of one histogram bin.</li>
 * </ol>
 * This cannot fix a tracker that steadily reports beats at the wrong metrical level (e.g. at 3/4 of
 * the real tempo); only {@link #fold} addresses the half/double case.
 */
final class BpmEstimator {

    /** Histogram bin width for beat gaps. */
    static final double BIN_SECONDS = 0.005;
    /** Gaps outside this range (in seconds) can't be a beat: 300 BPM .. 30 BPM. */
    static final double MIN_GAP = 0.2;
    static final double MAX_GAP = 2.0;
    /** A gap continues a run if within this fraction of k x the dominant gap. */
    static final double GRID_TOLERANCE = 0.06;
    /** Largest number of missed beats bridged inside one run. */
    static final int MAX_MISSED = 3;
    /** Fewer beats than this on the grid isn't enough to trust a fit. */
    static final int MIN_GRID_BEATS = 8;

    private BpmEstimator() {
    }

    /** Tempo in BPM from beat times in seconds, or empty if there isn't enough to go on. */
    static OptionalDouble estimate(List<Double> beatTimes) {
        List<Double> beats = beatTimes.stream().sorted().toList();
        if (beats.size() < 2) {
            return OptionalDouble.empty();
        }

        OptionalDouble dominant = dominantGap(beats);
        if (dominant.isEmpty()) {
            return OptionalDouble.empty();
        }
        double gap = dominant.getAsDouble();

        OptionalDouble period = fitPeriod(beats, gap);
        return OptionalDouble.of(60.0 / period.orElse(gap));
    }

    /**
     * Halves/doubles {@code bpm} until it lies within [min, max]. A range narrower than an octave
     * (max < 2 x min) can't always be satisfied; the result then ends up just below min.
     */
    static double fold(double bpm, double min, double max) {
        if (bpm <= 0) {
            return bpm;
        }
        double result = bpm;
        while (result > max) {
            result /= 2;
        }
        while (result < min && result * 2 <= max) {
            result *= 2;
        }
        return result;
    }

    static OptionalDouble dominantGap(List<Double> beats) {
        int binCount = (int) Math.ceil(MAX_GAP / BIN_SECONDS) + 1;
        int[] counts = new int[binCount];
        List<Double> gaps = new ArrayList<>();
        for (int i = 1; i < beats.size(); i++) {
            double gap = beats.get(i) - beats.get(i - 1);
            if (gap >= MIN_GAP && gap <= MAX_GAP) {
                gaps.add(gap);
                counts[(int) (gap / BIN_SECONDS)]++;
            }
        }
        if (gaps.isEmpty()) {
            return OptionalDouble.empty();
        }

        int bestBin = -1;
        int bestScore = -1;
        for (int b = 0; b < binCount; b++) {
            int score = counts[b] + (b > 0 ? counts[b - 1] : 0) + (b + 1 < binCount ? counts[b + 1] : 0);
            if (score > bestScore) {
                bestScore = score;
                bestBin = b;
            }
        }

        // Mean of the gaps in the winning bin and its neighbours: finer than one bin.
        double low = (bestBin - 1) * BIN_SECONDS;
        double high = (bestBin + 2) * BIN_SECONDS;
        return gaps.stream().filter(g -> g >= low && g < high).mapToDouble(Double::doubleValue).average();
    }

    /**
     * Least-squares beat period across all runs, each run with its own offset (pooled within-run
     * regression of time on beat number). Empty if too few beats sit on the grid.
     */
    static OptionalDouble fitPeriod(List<Double> beats, double dominantGap) {
        List<List<double[]>> runs = new ArrayList<>();
        List<double[]> run = new ArrayList<>();
        run.add(new double[] { 0, beats.get(0) });
        int index = 0;
        for (int i = 1; i < beats.size(); i++) {
            double gap = beats.get(i) - beats.get(i - 1);
            long multiple = Math.round(gap / dominantGap);
            boolean onGrid = multiple >= 1 && multiple <= MAX_MISSED + 1
                    && Math.abs(gap - multiple * dominantGap) <= GRID_TOLERANCE * multiple * dominantGap;
            if (onGrid) {
                index += (int) multiple;
            } else {
                runs.add(run);
                run = new ArrayList<>();
                index = 0;
            }
            run.add(new double[] { index, beats.get(i) });
        }
        runs.add(run);

        double sxy = 0;
        double sxx = 0;
        int gridBeats = 0;
        for (List<double[]> r : runs) {
            if (r.size() < 2) {
                continue;
            }
            double meanX = r.stream().mapToDouble(p -> p[0]).average().orElse(0);
            double meanY = r.stream().mapToDouble(p -> p[1]).average().orElse(0);
            for (double[] p : r) {
                sxy += (p[0] - meanX) * (p[1] - meanY);
                sxx += (p[0] - meanX) * (p[0] - meanX);
            }
            gridBeats += r.size();
        }
        if (gridBeats < MIN_GRID_BEATS || sxx <= 0) {
            return OptionalDouble.empty();
        }
        double period = sxy / sxx;
        return period > 0 ? OptionalDouble.of(period) : OptionalDouble.empty();
    }
}
