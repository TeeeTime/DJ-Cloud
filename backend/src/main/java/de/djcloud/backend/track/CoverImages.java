package de.djcloud.backend.track;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Iterator;
import java.util.Locale;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageOutputStream;

import lombok.extern.slf4j.Slf4j;

/**
 * Shared cover-art image operations: center-cropping non-square covers to a 1:1 square (matching
 * the UI's {@code object-cover} display) and JPEG encoding.
 */
@Slf4j
final class CoverImages {

    /** High JPEG quality for cropped embedded artwork so re-encoding introduces no visible loss. */
    private static final float EMBEDDED_JPEG_QUALITY = 0.92f;

    static {
        // Everything here works on in-memory streams; no reason for ImageIO to spill to temp files.
        ImageIO.setUseCache(false);
    }

    private CoverImages() {
    }

    /**
     * Center-crops {@code original} to a 1:1 square when its width and height differ.
     *
     * <p>Returns the exact {@code original} instance without decoding pixels when the image is
     * already square (dimensions are read from the header only), or when the format can't be
     * decoded by ImageIO (e.g. WebP or CMYK JPEG) — callers can check {@code result != original}
     * to tell whether a rewrite is actually needed.
     */
    static CoverArt cropToSquare(CoverArt original) {
        if (original == null || original.data() == null || original.data().length == 0) {
            return original;
        }

        try (ImageInputStream stream = ImageIO.createImageInputStream(new ByteArrayInputStream(original.data()))) {
            if (stream == null) {
                return original;
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(stream);
            if (!readers.hasNext()) {
                return original;
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(stream, true, true);
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (width <= 0 || height <= 0 || width == height) {
                    return original;
                }

                String formatName = reader.getFormatName();
                BufferedImage source = reader.read(0);
                if (source == null) {
                    return original;
                }

                int actualWidth = source.getWidth();
                int actualHeight = source.getHeight();
                if (actualWidth == actualHeight) {
                    return original;
                }

                boolean png = isPng(original.mimeType(), formatName);
                BufferedImage cropped = centerCrop(source, png);
                if (png) {
                    return new CoverArt(encodePng(cropped), "image/png");
                }
                return new CoverArt(encodeJpeg(cropped, EMBEDDED_JPEG_QUALITY), "image/jpeg");
            } finally {
                reader.dispose();
            }
        } catch (IOException | RuntimeException ex) {
            log.debug("Could not crop cover art to square, keeping the original instead", ex);
            return original;
        }
    }

    private static boolean isPng(String mimeType, String formatName) {
        if (mimeType != null && mimeType.toLowerCase(Locale.ROOT).contains("png")) {
            return true;
        }
        return formatName != null && formatName.equalsIgnoreCase("png");
    }

    private static BufferedImage centerCrop(BufferedImage source, boolean preserveAlpha) {
        int width = source.getWidth();
        int height = source.getHeight();
        int side = Math.min(width, height);
        int x = (width - side) / 2;
        int y = (height - side) / 2;

        boolean hasAlpha = preserveAlpha && source.getColorModel().hasAlpha();
        int imageType = hasAlpha ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB;
        BufferedImage target = new BufferedImage(side, side, imageType);
        Graphics2D g = target.createGraphics();
        try {
            if (!hasAlpha) {
                g.setColor(Color.BLACK);
                g.fillRect(0, 0, side, side);
            }
            g.drawImage(source, 0, 0, side, side, x, y, x + side, y + side, null);
        } finally {
            g.dispose();
        }
        return target;
    }

    /** Always produces opaque RGB, so transparent PNG covers come out on black, matching the dark UI. */
    static BufferedImage drawScaled(BufferedImage source, int width, int height) {
        BufferedImage target = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = target.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
            g.setColor(Color.BLACK);
            g.fillRect(0, 0, width, height);
            g.drawImage(source, 0, 0, width, height, null);
        } finally {
            g.dispose();
        }
        return target;
    }

    static byte[] encodeJpeg(BufferedImage image, float quality) throws IOException {
        Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName("jpeg");
        if (!writers.hasNext()) {
            throw new IOException("No JPEG writer available");
        }
        ImageWriter writer = writers.next();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ImageOutputStream stream = ImageIO.createImageOutputStream(out)) {
            writer.setOutput(stream);
            ImageWriteParam param = writer.getDefaultWriteParam();
            param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
            param.setCompressionQuality(quality);
            writer.write(null, new IIOImage(image, null, null), param);
        } finally {
            writer.dispose();
        }
        return out.toByteArray();
    }

    private static byte[] encodePng(BufferedImage image) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (!ImageIO.write(image, "png", out)) {
            throw new IOException("No PNG writer available");
        }
        return out.toByteArray();
    }
}
