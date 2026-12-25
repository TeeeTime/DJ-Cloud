package de.djcloud.backend.dig;

import jakarta.validation.constraints.NotNull;

public record DeclineRequest(@NotNull Long trackId) {
}
