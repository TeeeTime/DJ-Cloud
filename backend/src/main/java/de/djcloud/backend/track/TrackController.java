package de.djcloud.backend.track;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.springframework.core.io.UrlResource;
import org.springframework.core.io.support.ResourceRegion;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRange;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import de.djcloud.backend.auth.AppUserDetails;
import de.djcloud.backend.auth.AuthService;
import de.djcloud.backend.common.PageResponse;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/tracks")
@RequiredArgsConstructor
public class TrackController {

    private final TrackService trackService;
    private final TrackUploadService trackUploadService;
    private final TrackStorageService trackStorageService;
    private final TrackDownloadService trackDownloadService;
    private final AudioMetadataReader audioMetadataReader;
    private final TrackAnalysisQueue trackAnalysisQueue;
    private final AuthService authService;
    private final CoverThumbnails coverThumbnails;

    @GetMapping
    public PageResponse<TrackResponse> getTracks(@RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "30") int size, @RequestParam(defaultValue = "title") String sortBy,
            @RequestParam(defaultValue = "asc") String direction, @RequestParam(required = false) String query,
            @RequestParam(required = false) Long excludePlaylistId, @RequestParam(required = false) Integer minBpm,
            @RequestParam(required = false) Integer maxBpm, @RequestParam(required = false) Integer minDurationSeconds,
            @RequestParam(required = false) Integer maxDurationSeconds,
            @RequestParam(required = false) List<String> genres) {
        TrackSearchCriteria criteria = TrackSearchCriteria.fromParams(query, sortBy, direction, page, size,
                excludePlaylistId, minBpm, maxBpm, minDurationSeconds, maxDurationSeconds, genres);

        return trackService.search(criteria);
    }

    @GetMapping("/extremes")
    public TrackBoundsResponse getExtremes() {
        return trackService.getExtremes();
    }

    /** Most-recently-added tracks first, with each one flagged whether the caller has seen it yet. */
    @GetMapping("/recent")
    public RecentTracksResponse getRecentTracks(Authentication authentication, @RequestParam(defaultValue = "20") int limit) {
        Instant lastSeen = authService.getLastSeenRecentlyAddedAt((AppUserDetails) authentication.getPrincipal());
        return trackService.findRecent(limit, lastSeen);
    }

    /**
     * Current state of several tracks at once — lets a client re-check just the tracks still being
     * analyzed instead of re-fetching a whole listing. Declared before {@code /{id}} for readability;
     * Spring prefers the literal path either way.
     */
    @GetMapping("/batch")
    public List<TrackResponse> getTracksByIds(@RequestParam List<Long> ids) {
        return trackService.findByIds(ids);
    }

    @GetMapping("/{id}")
    public TrackResponse getTrack(@PathVariable Long id) {
        return trackService.findById(id);
    }

    /** Live snapshot of the analysis queue: what's waiting, and what's running right now. */
    @GetMapping("/queue")
    public TrackAnalysisQueueResponse getQueue() {
        return trackAnalysisQueue.snapshot();
    }

    /**
     * Puts every track in the library back through the full analysis pipeline (with BPM and key
     * re-detection), skipping any track already queued or actively running a full analysis.
     */
    @PostMapping("/reanalyze")
    public ReanalyzeAllResponse reanalyzeAllTracks() {
        return new ReanalyzeAllResponse(trackService.reanalyzeAll());
    }

    /**
     * Puts one track back through the full analysis pipeline — the manual way to retry a
     * {@code FAILED} track (or recover one stuck {@code PROCESSING}/{@code QUEUED} from before a
     * crash) without restarting the whole server, which only re-queues {@code FAILED} tracks on
     * its own (see {@code TrackAnalysisStartupRunner}).
     */
    @PostMapping("/{id}/reanalyze")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void reanalyzeTrack(@PathVariable Long id) {
        trackService.reanalyze(id);
    }

    /**
     * Streams the generated streaming preview — never the original upload (see API.md). Only exists
     * once a track's analysis has completed successfully. Supports HTTP range requests so browsers
     * can seek and start playback without downloading the whole file first.
     *
     * <p>Requires authentication — like {@code downloadTrack} below, streaming full audio is more
     * sensitive than browsing metadata (see {@code SecurityConfig}). Since an {@code <audio>} element
     * can't set an {@code Authorization} header, {@code JwtAuthFilter} also accepts a short-lived media
     * token (see {@code JwtService#generateMediaToken}) as a {@code ?token=} query param here.
     */
    @GetMapping("/{id}/audio")
    public ResponseEntity<ResourceRegion> getAudio(@PathVariable Long id, @RequestHeader HttpHeaders headers)
            throws IOException {
        Track track = trackService.findEntity(id);
        if (track.getPreviewFileName() == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No preview available for this track yet");
        }

        File file = trackStorageService.resolvePreview(track.getPreviewFileName());
        if (!file.exists()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No preview available for this track yet");
        }

        UrlResource resource = new UrlResource(file.toURI());
        long contentLength = resource.contentLength();
        List<HttpRange> ranges = headers.getRange();

        // A ResourceRegion body always makes Spring write a Content-Range header, which is only
        // valid on a 206 — so this always responds 206, capping the chunk size on the first,
        // range-less request so the browser naturally follows up with further range requests
        // instead of receiving (and choking on) the whole file as "partial" content.
        ResourceRegion region;
        if (ranges.isEmpty()) {
            long rangeLength = Math.min(1_000_000, contentLength);
            region = new ResourceRegion(resource, 0, rangeLength);
        } else {
            HttpRange range = ranges.get(0);
            long start = range.getRangeStart(contentLength);
            long end = range.getRangeEnd(contentLength);
            long rangeLength = Math.min(1_000_000, end - start + 1);
            region = new ResourceRegion(resource, start, rangeLength);
        }

        return ResponseEntity.status(HttpStatus.PARTIAL_CONTENT)
                .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                .contentType(MediaType.parseMediaType("audio/mpeg"))
                .body(region);
    }

    /**
     * The track's pre-computed ambient-mode bass reactivity (see {@link BassReactivity} for the
     * binary format). Requires authentication like {@code getAudio}, since it's derived from the
     * audio; fetched with an {@code Authorization} header, so no media token is involved. 404 if the
     * track has none (not analysed yet, or that optional analysis failed).
     */
    @GetMapping("/{id}/reactivity")
    public ResponseEntity<byte[]> getReactivity(@PathVariable Long id) throws IOException {
        Track track = trackService.findEntity(id);
        File file = track.getReactivityFileName() == null ? null
                : trackStorageService.resolveReactivity(track.getReactivityFileName());
        if (file == null || !file.exists()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No reactivity data for this track");
        }

        return ResponseEntity.ok()
                // replaced (under a new file name) on every re-analysis; the frontend caches it in memory
                .cacheControl(CacheControl.noCache().cachePrivate())
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .body(Files.readAllBytes(file.toPath()));
    }

    /**
     * Reads the embedded cover art directly out of the audio file's tag and streams it back — no
     * separate cover image is ever stored. Non-square artwork is always center-cropped to a 1:1
     * square; with {@code ?size=} the image is additionally downscaled to fit (see
     * {@link CoverThumbnails}, which also caches those results in memory).
     *
     * <p>{@code ?v=} is the track's {@code coverVersion}; when present the response is marked as
     * immutable for browsers, since a changed cover always gets a new version and thus a new URL.
     *
     * <p>Requires authentication, same as {@code getAudio} above — including the media-token query
     * param, since {@code <img>} tags can't set an {@code Authorization} header either.
     */
    @GetMapping("/{id}/cover")
    public ResponseEntity<byte[]> getCover(@PathVariable Long id, @RequestParam(required = false) Integer size,
            @RequestParam(name = "v", required = false) Long version) {
        if (size != null && !CoverThumbnails.ALLOWED_SIZES.contains(size)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Unsupported cover size — allowed: " + CoverThumbnails.ALLOWED_SIZES);
        }

        Track track = trackService.findEntity(id);

        // A versioned URL never changes content (a changed cover gets a new version, see
        // Track#coverVersion), so browsers may keep it for good. Unversioned requests (older
        // clients) must revalidate every time, since the cover behind them can change.
        CacheControl cacheControl = version != null
                ? CacheControl.maxAge(365, TimeUnit.DAYS).cachePrivate().immutable()
                : CacheControl.noCache().cachePrivate();

        if (size != null) {
            CoverArt cached = coverThumbnails.cached(track.getId(), track.getCoverVersion(), size);
            if (cached != null) {
                return coverResponse(cached, cacheControl);
            }
        }

        CoverArt cover = readCover(track);
        if (cover == null) {
            // Cacheable too (a cover added later bumps the version, so the client asks a new URL),
            // but only for a day: a file that was briefly unreadable mustn't hide its cover forever.
            CacheControl notFoundCache = version != null
                    ? CacheControl.maxAge(1, TimeUnit.DAYS).cachePrivate()
                    : CacheControl.noCache().cachePrivate();
            return ResponseEntity.status(HttpStatus.NOT_FOUND).cacheControl(notFoundCache).build();
        }

        if (size != null) {
            cover = coverThumbnails.resize(track.getId(), track.getCoverVersion(), size, cover);
        } else {
            cover = CoverImages.cropToSquare(cover);
        }
        return coverResponse(cover, cacheControl);
    }

    private CoverArt readCover(Track track) {
        if (track.getFileName() == null) {
            return null;
        }
        File file = trackStorageService.resolve(track.getFileName());
        if (!file.exists()) {
            return null;
        }
        return audioMetadataReader.readArtwork(file);
    }

    private static ResponseEntity<byte[]> coverResponse(CoverArt cover, CacheControl cacheControl) {
        MediaType mediaType = cover.mimeType() != null ? MediaType.parseMediaType(cover.mimeType()) : MediaType.IMAGE_JPEG;
        return ResponseEntity.ok()
                .contentType(mediaType)
                .cacheControl(cacheControl)
                .body(cover.data());
    }

    /**
     * Downloads the original uploaded audio file (never the streaming preview) under a
     * human-readable "{Title} - {Artist(s)}.{ext}" filename instead of its internal UUID storage
     * name. Unlike the rest of {@code GET /api/tracks/**}, this requires authentication — see
     * {@code SecurityConfig} — since actually downloading audio bytes is more sensitive than
     * browsing metadata.
     */
    @GetMapping("/{id}/download")
    public ResponseEntity<byte[]> downloadTrack(@PathVariable Long id) {
        TrackDownloadService.TrackFile file = trackDownloadService.getDownloadFile(id);
        ContentDisposition disposition = ContentDisposition.attachment()
                .filename(file.fileName(), StandardCharsets.UTF_8)
                .build();

        // Spring's ContentDisposition embeds a title/artist containing a non-ASCII character
        // (e.g. an accented name) into the legacy "filename" parameter as a raw high-byte
        // character rather than percent-encoding it — technically legal per RFC 6266, but it
        // breaks HTTP clients that reject any non-ASCII byte in a header value outright (confirmed
        // against the desktop sync client's Rust HTTP stack). The RFC 5987 "filename*" parameter
        // Spring generates alongside it is already correctly percent-encoded and unaffected; only
        // the legacy fallback needs sanitizing, so every client gets a usable filename either way.
        String headerValue = disposition.toString()
                .replace("filename=\"" + file.fileName() + "\"",
                        "filename=\"" + DownloadFilenames.asciiFallback(file.fileName()) + "\"");

        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(file.mediaType()))
                .header(HttpHeaders.CONTENT_DISPOSITION, headerValue)
                .body(file.data());
    }

    /** Reads title/artist/duration from the file's tags, with placeholders for anything not yet analyzed. */
    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public TrackResponse uploadTrack(@RequestParam("file") MultipartFile file,
            @RequestParam(defaultValue = "false") boolean confirmDuplicate) {
        return trackUploadService.upload(file, confirmDuplicate);
    }

    /** The upload looked like a duplicate and {@code confirmDuplicate} wasn't set — let the client ask the user. */
    @ExceptionHandler(DuplicateTrackException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public DuplicateTrackResponse handleDuplicateTrack(DuplicateTrackException ex) {
        return DuplicateTrackResponse.fromException(ex);
    }

    @PutMapping("/{id}")
    public TrackResponse updateTrack(@PathVariable Long id, @Valid @RequestBody TrackUpdateRequest request) {
        return trackService.update(id, request);
    }

    /**
     * Replaces the track's embedded cover art. Non-square images are center-cropped to a 1:1 square
     * before being written straight into the original audio file's artwork tag (there's no separate
     * cover storage — see {@code GET /{id}/cover}).
     */
    @PutMapping(value = "/{id}/cover", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public CoverVersionResponse updateCover(@PathVariable Long id, @RequestParam("file") MultipartFile file) {
        return new CoverVersionResponse(trackService.updateCover(id, file));
    }

    /** Clears the track's embedded cover art entirely. There's no separate cover storage to delete. */
    @DeleteMapping("/{id}/cover")
    public CoverVersionResponse removeCover(@PathVariable Long id) {
        return new CoverVersionResponse(trackService.removeCover(id));
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteTrack(@PathVariable Long id) {
        trackService.delete(id);
    }
}
