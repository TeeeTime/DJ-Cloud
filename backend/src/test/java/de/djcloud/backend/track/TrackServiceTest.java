package de.djcloud.backend.track;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.inOrder;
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
import java.util.Optional;
import java.util.Set;

import javax.imageio.ImageIO;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.web.server.ResponseStatusException;

import de.djcloud.backend.artist.ArtistRepository;
import de.djcloud.backend.dig.TrackDeclineRepository;
import de.djcloud.backend.genre.GenreRepository;
import de.djcloud.backend.playlist.PlaylistTrackRepository;

/** Covers {@link TrackService#reanalyze} — the manual, single-track equivalent of what
 * TrackAnalysisStartupRunner does automatically for FAILED tracks on startup. */
class TrackServiceTest {

    private final TrackRepository trackRepository = mock(TrackRepository.class);
    private final TrackStorageService trackStorageService = mock(TrackStorageService.class);
    private final AudioMetadataWriter audioMetadataWriter = mock(AudioMetadataWriter.class);
    private final TrackAnalysisQueue trackAnalysisQueue = mock(TrackAnalysisQueue.class);
    private final TrackService trackService = new TrackService(trackRepository, mock(ArtistRepository.class),
            mock(GenreRepository.class), trackStorageService, audioMetadataWriter,
            mock(PlaylistTrackRepository.class), mock(TrackDeclineRepository.class), trackAnalysisQueue);

    @Test
    void reanalyze_requeuesTheTrackRegardlessOfItsCurrentStatus() {
        Track track = new Track();
        track.setId(1L);
        track.setTitle("Some Song");
        track.setStatus(TrackStatus.READY);
        when(trackRepository.findById(1L)).thenReturn(Optional.of(track));

        trackService.reanalyze(1L);

        assertThat(track.getStatus()).isEqualTo(TrackStatus.QUEUED);
        verify(trackRepository).save(track);
        verify(trackAnalysisQueue).enqueue(1L, "Some Song", true);
    }

    @Test
    void reanalyze_aNonexistentTrack_throws404AndNeverEnqueues() {
        when(trackRepository.findById(99L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> trackService.reanalyze(99L))
                .isInstanceOfSatisfying(ResponseStatusException.class,
                        ex -> assertThat(ex.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
        verify(trackAnalysisQueue, never()).enqueue(org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.anyBoolean());
    }

    @Test
    void reanalyzeAll_requeuesEveryNonPendingTrackInIdOrderWithRedetection() {
        Track first = new Track();
        first.setId(1L);
        first.setTitle("First");
        first.setStatus(TrackStatus.READY);

        Track second = new Track();
        second.setId(2L);
        second.setTitle("Second");
        second.setStatus(TrackStatus.FAILED);

        Track third = new Track();
        third.setId(3L);
        third.setTitle("Third");
        third.setStatus(TrackStatus.PROCESSING);

        when(trackAnalysisQueue.pendingFullAnalysisTrackIds()).thenReturn(Set.of());
        when(trackRepository.findAllByOrderById()).thenReturn(List.of(first, second, third));

        int queued = trackService.reanalyzeAll();

        assertThat(queued).isEqualTo(3);
        assertThat(first.getStatus()).isEqualTo(TrackStatus.QUEUED);
        assertThat(second.getStatus()).isEqualTo(TrackStatus.QUEUED);
        assertThat(third.getStatus()).isEqualTo(TrackStatus.QUEUED);
        verify(trackRepository).saveAll(List.of(first, second, third));

        var order = inOrder(trackAnalysisQueue);
        order.verify(trackAnalysisQueue).enqueue(1L, "First", true);
        order.verify(trackAnalysisQueue).enqueue(2L, "Second", true);
        order.verify(trackAnalysisQueue).enqueue(3L, "Third", true);
    }

    @Test
    void reanalyzeAll_skipsTracksAlreadyPendingInQueue() {
        Track alreadyRunning = new Track();
        alreadyRunning.setId(1L);
        alreadyRunning.setTitle("Running");
        alreadyRunning.setStatus(TrackStatus.PROCESSING);

        Track alreadyQueued = new Track();
        alreadyQueued.setId(2L);
        alreadyQueued.setTitle("Waiting");
        alreadyQueued.setStatus(TrackStatus.QUEUED);

        Track ready = new Track();
        ready.setId(3L);
        ready.setTitle("Ready");
        ready.setStatus(TrackStatus.READY);

        when(trackAnalysisQueue.pendingFullAnalysisTrackIds()).thenReturn(Set.of(1L, 2L));
        when(trackRepository.findAllByOrderById()).thenReturn(List.of(alreadyRunning, alreadyQueued, ready));

        int queued = trackService.reanalyzeAll();

        assertThat(queued).isEqualTo(1);
        assertThat(alreadyRunning.getStatus()).isEqualTo(TrackStatus.PROCESSING);
        assertThat(alreadyQueued.getStatus()).isEqualTo(TrackStatus.QUEUED);
        assertThat(ready.getStatus()).isEqualTo(TrackStatus.QUEUED);
        verify(trackRepository).saveAll(List.of(ready));
        verify(trackAnalysisQueue).enqueue(3L, "Ready", true);
        verify(trackAnalysisQueue, never()).enqueue(1L, "Running", true);
        verify(trackAnalysisQueue, never()).enqueue(2L, "Waiting", true);
    }

    @Test
    void reanalyzeAll_emptyLibrary_returnsZeroWithoutSavingOrEnqueuing() {
        when(trackAnalysisQueue.pendingFullAnalysisTrackIds()).thenReturn(Set.of());
        when(trackRepository.findAllByOrderById()).thenReturn(List.of());

        int queued = trackService.reanalyzeAll();

        assertThat(queued).isZero();
        verify(trackRepository, never()).saveAll(anyList());
        verify(trackAnalysisQueue, never()).enqueue(org.mockito.ArgumentMatchers.anyLong(),
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyBoolean());
    }

    @Test
    void updateCover_cropsNonSquareUploadToSquareBeforeEmbedding(@TempDir File tempDir) throws IOException {
        File audioFile = new File(tempDir, "track.mp3");
        Files.write(audioFile.toPath(), new byte[] { 1, 2, 3, 4 });

        Track track = new Track();
        track.setId(7L);
        track.setFileName("track.mp3");
        track.setCoverVersion(0L);
        when(trackRepository.findById(7L)).thenReturn(Optional.of(track));
        when(trackStorageService.resolve("track.mp3")).thenReturn(audioFile);

        BufferedImage wide = new BufferedImage(160, 80, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = wide.createGraphics();
        g.setColor(Color.RED);
        g.fillRect(0, 0, 160, 80);
        g.setColor(Color.BLUE);
        g.fillRect(40, 0, 80, 80);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(wide, "png", out);

        MockMultipartFile upload = new MockMultipartFile("file", "cover.png", "image/png", out.toByteArray());
        long newVersion = trackService.updateCover(7L, upload);

        ArgumentCaptor<byte[]> bytesCaptor = ArgumentCaptor.forClass(byte[].class);
        verify(audioMetadataWriter).writeArtwork(org.mockito.ArgumentMatchers.eq(audioFile), bytesCaptor.capture(),
                org.mockito.ArgumentMatchers.eq("image/png"));
        BufferedImage written = ImageIO.read(new ByteArrayInputStream(bytesCaptor.getValue()));
        assertThat(written.getWidth()).isEqualTo(80);
        assertThat(written.getHeight()).isEqualTo(80);
        assertThat(new Color(written.getRGB(0, 0))).isEqualTo(Color.BLUE);
        assertThat(newVersion).isGreaterThan(0L);
        assertThat(track.getCoverVersion()).isEqualTo(newVersion);
        assertThat(track.getSizeBytes()).isEqualTo(audioFile.length());
        verify(trackRepository).save(track);
    }
}
