package de.djcloud.backend.dig;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.Test;

class CamelotWheelTest {

    @Test
    void compatibleKeysIncludeWrapAroundAndRelative() {
        assertThat(CamelotWheel.compatibleKeys(List.of("12A")))
                .containsExactlyInAnyOrder("12A", "11A", "1A", "12B");
        assertThat(CamelotWheel.compatibleKeys(List.of("1B")))
                .containsExactlyInAnyOrder("1B", "12B", "2B", "1A");
    }

    @Test
    void matchesStrongestHarmonicRelation() {
        var exact = CamelotWheel.matchAgainst("8A", List.of("7A", "8A", "8B"));
        assertThat(exact).isPresent();
        assertThat(exact.get().kind()).isEqualTo(CamelotWheel.MatchKind.EXACT);
        assertThat(exact.get().playlistKey()).isEqualTo("8A");

        var adjacent = CamelotWheel.matchAgainst("1A", List.of("12A"));
        assertThat(adjacent).isPresent();
        assertThat(adjacent.get().kind()).isEqualTo(CamelotWheel.MatchKind.ADJACENT);

        var relative = CamelotWheel.matchAgainst("8B", List.of("8A"));
        assertThat(relative).isPresent();
        assertThat(relative.get().kind()).isEqualTo(CamelotWheel.MatchKind.RELATIVE);

        assertThat(CamelotWheel.matchAgainst("3A", List.of("8A"))).isEmpty();
        assertThat(CamelotWheel.matchAgainst("not-a-key", List.of("8A"))).isEmpty();
    }
}
