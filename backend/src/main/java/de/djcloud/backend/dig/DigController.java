package de.djcloud.backend.dig;

import java.util.List;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import de.djcloud.backend.auth.AppUserDetails;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

/** Crate Digger: swipe through recommended tracks for one playlist. EDITOR/ADMIN only. */
@RestController
@RequestMapping("/api/dig/{playlistId}")
@RequiredArgsConstructor
public class DigController {

    private final DigService digService;

    /** Next card, or 204 when every candidate has been added or declined. */
    @GetMapping("/next")
    public ResponseEntity<DigCardResponse> next(@PathVariable Long playlistId,
            @RequestParam(required = false) List<Long> exclude, Authentication authentication) {
        return digService.next(playlistId, exclude, (AppUserDetails) authentication.getPrincipal())
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.noContent().build());
    }

    @GetMapping("/genres")
    public List<String> genres(@PathVariable Long playlistId, Authentication authentication) {
        return digService.genres(playlistId, (AppUserDetails) authentication.getPrincipal());
    }

    @PostMapping("/declines")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void decline(@PathVariable Long playlistId, @Valid @RequestBody DeclineRequest request,
            Authentication authentication) {
        digService.decline(playlistId, request.trackId(), (AppUserDetails) authentication.getPrincipal());
    }

    @DeleteMapping("/declines/{trackId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void undoDecline(@PathVariable Long playlistId, @PathVariable Long trackId,
            Authentication authentication) {
        digService.undoDecline(playlistId, trackId, (AppUserDetails) authentication.getPrincipal());
    }

    /** Restart the deck: forget all of the caller's declines for this playlist. */
    @DeleteMapping("/declines")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void restart(@PathVariable Long playlistId, Authentication authentication) {
        digService.restart(playlistId, (AppUserDetails) authentication.getPrincipal());
    }
}
