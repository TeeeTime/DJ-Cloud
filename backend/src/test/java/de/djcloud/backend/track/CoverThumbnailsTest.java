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

/** Covers {@link CoverThumbnails}'s square center-crop and downscaling behavior. */
class CoverThumbnailsTest {

    private final CoverThumbnails coverThumbnails = new CoverThumbnails();

    @Test
    void largeLandscapeImage_isCenterCroppedAndDownscaledToRequestedSquare() throws IOException {
        BufferedImage image = new BufferedImage(400, 200, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 400, 200);
        g.setColor(Color.GREEN);
        g.fillRect(100, 0, 200, 200);
        g.dispose();

        CoverArt result = coverThumbnails.resize(1L, 0L, 64, new CoverArt(encodePng(image), "image/png"));

        assertThat(result.mimeType()).isEqualTo("image/jpeg");
        BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(result.data()));
        assertThat(decoded.getWidth()).isEqualTo(64);
        assertThat(decoded.getHeight()).isEqualTo(64);
        Color corner = new Color(decoded.getRGB(4, 4));
        assertThat(corner.getGreen()).isGreaterThan(200);
        assertThat(corner.getRed()).isLessThan(50);
    }

    @Test
    void smallNonSquareImage_isStillCenterCroppedWithoutUpscaling() throws IOException {
        BufferedImage image = new BufferedImage(200, 100, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 200, 100);
        g.setColor(Color.BLUE);
        g.fillRect(50, 0, 100, 100);
        g.dispose();

        CoverArt result = coverThumbnails.resize(2L, 0L, 512, new CoverArt(encodePng(image), "image/png"));

        BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(result.data()));
        assertThat(decoded.getWidth()).isEqualTo(100);
        assertThat(decoded.getHeight()).isEqualTo(100);
        Color corner = new Color(decoded.getRGB(4, 4));
        assertThat(corner.getBlue()).isGreaterThan(200);
        assertThat(corner.getRed()).isLessThan(50);
    }

    @Test
    void smallAlreadySquareImage_returnsOriginalWithoutReencoding() throws IOException {
        BufferedImage image = new BufferedImage(64, 64, BufferedImage.TYPE_INT_RGB);
        CoverArt original = new CoverArt(encodePng(image), "image/png");

        CoverArt result = coverThumbnails.resize(3L, 0L, 128, original);

        assertThat(result).isSameAs(original);
    }

    @Test
    void largeSquareImage_isDownscaledToSquare() throws IOException {
        BufferedImage image = new BufferedImage(512, 512, BufferedImage.TYPE_INT_RGB);
        CoverArt original = new CoverArt(encodePng(image), "image/png");

        CoverArt result = coverThumbnails.resize(4L, 0L, 128, original);

        BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(result.data()));
        assertThat(decoded.getWidth()).isEqualTo(128);
        assertThat(decoded.getHeight()).isEqualTo(128);
    }

    private static byte[] encodePng(BufferedImage image) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return out.toByteArray();
    }
}
