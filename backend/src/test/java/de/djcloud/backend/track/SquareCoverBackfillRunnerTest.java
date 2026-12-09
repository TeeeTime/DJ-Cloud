package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.List;

import javax.imageio.ImageIO;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

/** Covers {@link SquareCoverBackfillRunner}'s startup backfill of existing non-square covers. */
class SquareCoverBackfillRunnerTest {

    private final TrackRepository trackRepository = mock(TrackRepository.class);
    private final TrackStorageService trackStorageService = mock(TrackStorageService.class);
    private final AudioMetadataReader audioMetadataReader = mock(AudioMetadataReader.class);
    private final AudioMetadataWriter audioMetadataWriter = mock(AudioMetadataWriter.class);
    private final SquareCoverBackfillRunner runner = new SquareCoverBackfillRunner(trackRepository,
            trackStorageService, audioMetadataReader, audioMetadataWriter);

    @Test
    void cropsNonSquareCovers_skipsAlreadySquareAndContinuesPastWriteFailures(@TempDir File tempDir) throws IOException {
        File wideFile = new File(tempDir, "wide.mp3");
        File squareFile = new File(tempDir, "square.mp3");
        File failingFile = new File(tempDir, "failing.mp3");
        Files.write(wideFile.toPath(), new byte[] { 1, 2, 3, 4, 5 });
        Files.write(squareFile.toPath(), new byte[] { 1, 2, 3 });
        Files.write(failingFile.toPath(), new byte[] { 1, 2 });

        Track wideTrack = track(1L, "wide.mp3", 0L);
        Track squareTrack = track(2L, "square.mp3", 0L);
        Track noCoverTrack = track(3L, "missing.mp3", 0L);
        Track failingTrack = track(4L, "failing.mp3", 5L);

        when(trackRepository.findAll()).thenReturn(List.of(failingTrack, squareTrack, noCoverTrack, wideTrack));
        when(trackStorageService.resolve("wide.mp3")).thenReturn(wideFile);
        when(trackStorageService.resolve("square.mp3")).thenReturn(squareFile);
        when(trackStorageService.resolve("missing.mp3")).thenReturn(new File(tempDir, "does-not-exist.mp3"));
        when(trackStorageService.resolve("failing.mp3")).thenReturn(failingFile);

        CoverArt wideCover = new CoverArt(encodePng(160, 80, Color.GREEN), "image/png");
        CoverArt squareCover = new CoverArt(encodePng(80, 80, Color.BLUE), "image/png");
        when(audioMetadataReader.readArtwork(wideFile)).thenReturn(wideCover);
        when(audioMetadataReader.readArtwork(squareFile)).thenReturn(squareCover);
        when(audioMetadataReader.readArtwork(failingFile)).thenReturn(wideCover);

        doThrow(new AudioMetadataException("corrupt file", new RuntimeException()))
                .when(audioMetadataWriter).writeArtwork(eq(failingFile), any(), any());

        runner.run(null);

        // Wide track gets cropped, version bumped, sizeBytes refreshed, and saved.
        ArgumentCaptor<byte[]> bytesCaptor = ArgumentCaptor.forClass(byte[].class);
        verify(audioMetadataWriter).writeArtwork(eq(wideFile), bytesCaptor.capture(), eq("image/png"));
        BufferedImage written = ImageIO.read(new ByteArrayInputStream(bytesCaptor.getValue()));
        assertThat(written.getWidth()).isEqualTo(80);
        assertThat(written.getHeight()).isEqualTo(80);
        assertThat(wideTrack.getCoverVersion()).isGreaterThan(0L);
        assertThat(wideTrack.getSizeBytes()).isEqualTo(wideFile.length());
        verify(trackRepository).save(wideTrack);

        // Already-square track is untouched.
        verify(audioMetadataWriter, never()).writeArtwork(eq(squareFile), any(), any());
        verify(trackRepository, never()).save(squareTrack);
        assertThat(squareTrack.getCoverVersion()).isZero();

        // Failing track doesn't abort the run and is not saved.
        verify(trackRepository, never()).save(failingTrack);
        assertThat(failingTrack.getCoverVersion()).isEqualTo(5L);
    }

    private static Track track(Long id, String fileName, long coverVersion) {
        Track track = new Track();
        track.setId(id);
        track.setFileName(fileName);
        track.setCoverVersion(coverVersion);
        return track;
    }

    private static byte[] encodePng(int width, int height, Color color) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        g.setColor(color);
        g.fillRect(0, 0, width, height);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        return out.toByteArray();
    }
}
