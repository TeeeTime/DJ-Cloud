package de.djcloud.backend.track;

/**
 * The tasks run, in order, for every track that goes through the analysis pipeline. A startup
 * backfill for older tracks runs {@link #REACTIVITY_ANALYSIS} on its own.
 */
public enum AnalysisStep {
    VALIDATION,
    REMUX,
    PREVIEW_GENERATION,
    BPM_ANALYSIS,
    KEY_ANALYSIS,
    REACTIVITY_ANALYSIS
}
