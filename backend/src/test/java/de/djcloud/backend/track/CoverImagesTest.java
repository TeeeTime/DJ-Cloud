package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;

import javax.imageio.ImageIO;

import org.junit.jupiter.api.Test;

/** Covers {@link CoverImages#cropToSquare}'s center-crop, format preservation, and fast-path behavior. */
class CoverImagesTest {

    @Test
    void landscapeJpeg_isCenterCroppedDroppingSideBorders() throws IOException {
        // 200x100 with red 50px borders on left and right, green 100x100 center.
        BufferedImage image = new BufferedImage(200, 100, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 200, 100);
        g.setColor(Color.GREEN);
        g.fillRect(50, 0, 100, 100);
        g.dispose();

        CoverArt original = new CoverArt(encode(image, "jpeg"), "image/jpeg");
        CoverArt result = CoverImages.cropToSquare(original);

        assertThat(result).isNotSameAs(original);
        assertThat(result.mimeType()).isEqualTo("image/jpeg");

        BufferedImage cropped = ImageIO.read(new ByteArrayInputStream(result.data()));
        assertThat(cropped.getWidth()).isEqualTo(100);
        assertThat(cropped.getHeight()).isEqualTo(100);

        // Every corner of the cropped square should come from the green center, not the red sidebars.
        Color corner = new Color(cropped.getRGB(5, 5));
        assertThat(corner.getGreen()).isGreaterThan(200);
        assertThat(corner.getRed()).isLessThan(50);
    }

    @Test
    void portraitPngWithAlpha_isCenterCroppedPreservingPngAndTransparency() throws IOException {
        // 60x120 with opaque red top/bottom strips and semi-transparent blue center.
        BufferedImage image = new BufferedImage(60, 120, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = image.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 60, 30);
        g.fillRect(0, 90, 60, 30);
        g.setColor(new Color(0, 0, 255, 128));
        g.fillRect(0, 30, 60, 60);
        g.dispose();

        CoverArt original = new CoverArt(encode(image, "png"), "image/png");
        CoverArt result = CoverImages.cropToSquare(original);

        assertThat(result).isNotSameAs(original);
        assertThat(result.mimeType()).isEqualTo("image/png");

        BufferedImage cropped = ImageIO.read(new ByteArrayInputStream(result.data()));
        assertThat(cropped.getWidth()).isEqualTo(60);
        assertThat(cropped.getHeight()).isEqualTo(60);
        Color center = new Color(cropped.getRGB(30, 30), true);
        assertThat(center.getBlue()).isEqualTo(255);
        assertThat(center.getAlpha()).isEqualTo(128);
    }

    @Test
    void alreadySquareImage_returnsOriginalInstanceUntouched() throws IOException {
        BufferedImage image = new BufferedImage(100, 100, BufferedImage.TYPE_INT_RGB);
        CoverArt original = new CoverArt(encode(image, "png"), "image/png");

        CoverArt result = CoverImages.cropToSquare(original);

        assertThat(result).isSameAs(original);
    }

    @Test
    void unreadableBytes_fallsBackToOriginalWithoutThrowing() {
        CoverArt original = new CoverArt(new byte[] { 1, 2, 3, 4 }, "image/webp");

        CoverArt result = CoverImages.cropToSquare(original);

        assertThat(result).isSameAs(original);
    }

    private static byte[] encode(BufferedImage image, String format) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, format, out);
        return out.toByteArray();
    }
}
