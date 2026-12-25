package de.djcloud.backend.track;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Semaphore;

import javax.imageio.ImageIO;

import org.springframework.stereotype.Component;

import lombok.extern.slf4j.Slf4j;

/**
 * Center-cropped square, downscaled cover art for {@code GET /api/tracks/{id}/cover?size=}.
 * Embedded artwork is often 1000–3000px, while the UI shows it at 32–56px. Sending the original
 * makes every browser download and decode tens of megabytes per visible row.
 *
 * <p>Results are kept in a small in-memory LRU cache keyed by track, cover version and size. A changed
 * cover gets a new version (see {@link Track#getCoverVersion}), so a stale entry can never be served for
 * the new cover; it just ages out. Resizing itself decodes the full-size original, so at most
 * {@link #MAX_CONCURRENT_RESIZES} run at once to keep a burst of thumbnail requests (a freshly opened
 * library page) from spiking server memory.
 */
@Slf4j
@Component
class CoverThumbnails {

    /** Only these sizes are served — keeps the cache (server and browser) from fragmenting. */
    static final Set<Integer> ALLOWED_SIZES = Set.of(64, 128, 512);

    private static final int MAX_CACHE_ENTRIES = 2000;
    private static final int MAX_CONCURRENT_RESIZES = 2;
    private static final float JPEG_QUALITY = 0.85f;

    private final Semaphore resizePermits = new Semaphore(MAX_CONCURRENT_RESIZES);

    private final Map<String, CoverArt> cache = new LinkedHashMap<>(256, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, CoverArt> eldest) {
            return size() > MAX_CACHE_ENTRIES;
        }
    };

    CoverThumbnails() {
        // Everything here works on in-memory streams; no reason for ImageIO to spill to temp files.
        ImageIO.setUseCache(false);
    }

    CoverArt cached(long trackId, long coverVersion, int size) {
        synchronized (cache) {
            return cache.get(key(trackId, coverVersion, size));
        }
    }

    /**
     * Returns the cover center-cropped to a 1:1 square and downscaled to fit within
     * {@code size}×{@code size} (never upscaled). Falls back to the original bytes if it's already
     * square and small enough, or if the format can't be decoded by ImageIO (e.g. WebP or CMYK
     * JPEG): a too-large image is still better than no image.
     */
    CoverArt resize(long trackId, long coverVersion, int size, CoverArt original) {
        CoverArt result;
        try {
            resizePermits.acquire();
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return original;
        }
        try {
            result = scale(original, size);
        } finally {
            resizePermits.release();
        }

        synchronized (cache) {
            cache.put(key(trackId, coverVersion, size), result);
        }
        return result;
    }

    private static String key(long trackId, long coverVersion, int size) {
        return trackId + ":" + coverVersion + ":" + size;
    }

    private static CoverArt scale(CoverArt original, int size) {
        try {
            BufferedImage source = ImageIO.read(new ByteArrayInputStream(original.data()));
            if (source == null) {
                return original;
            }

            int width = source.getWidth();
            int height = source.getHeight();
            int side = Math.min(width, height);
            if (width == height && side <= size) {
                return original;
            }

            // Center-crop to a 1:1 square (matching CSS object-cover) before downscaling.
            BufferedImage current = width == height
                    ? source
                    : source.getSubimage((width - side) / 2, (height - side) / 2, side, side);

            int targetSize = Math.min(side, size);

            // Halve repeatedly first, then do the final step: a single big bilinear downscale
            // skips most source pixels and looks noticeably aliased.
            int currentSize = side;
            boolean drawn = false;
            while (currentSize / 2 >= targetSize) {
                currentSize /= 2;
                current = CoverImages.drawScaled(current, currentSize, currentSize);
                drawn = true;
            }
            if (currentSize != targetSize || !drawn) {
                current = CoverImages.drawScaled(current, targetSize, targetSize);
            }

            return new CoverArt(CoverImages.encodeJpeg(current, JPEG_QUALITY), "image/jpeg");
        } catch (IOException | RuntimeException ex) {
            log.debug("Could not downscale cover art, serving the original instead", ex);
            return original;
        }
    }
}
