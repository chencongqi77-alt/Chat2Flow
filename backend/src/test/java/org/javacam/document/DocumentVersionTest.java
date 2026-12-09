package org.javacam.document;

import java.io.IOException;
import java.nio.file.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class DocumentVersionTest {
    @Test void stableVersionDetectsReplacementAndSameLengthEditsWithRestoredTimestamp(@TempDir Path root) throws Exception {
        Path pdf = Files.writeString(root.resolve("source.pdf"), "original");
        var time = Files.getLastModifiedTime(pdf);
        var first = LibraryFiles.documentVersion(pdf);
        assertEquals(first, LibraryFiles.documentVersion(pdf));
        Files.writeString(pdf, "modified");
        Files.setLastModifiedTime(pdf, time);
        var second = LibraryFiles.documentVersion(pdf);
        assertNotEquals(first, second);
        Path newer = Files.writeString(root.resolve("new.pdf"), "new file");
        Files.setLastModifiedTime(newer, time);
        Files.move(newer, pdf, StandardCopyOption.REPLACE_EXISTING);
        assertNotEquals(second, LibraryFiles.documentVersion(pdf));
        Files.delete(pdf);
        assertThrows(IOException.class, () -> LibraryFiles.documentVersion(pdf));
    }

    @Test void linklessProviderRetainsVersionAndReaderPath(@TempDir Path root) throws Exception {
        var uri = java.net.URI.create("jar:" + root.resolve("test.zip").toUri());
        try (var fs = FileSystems.newFileSystem(uri, java.util.Map.of("create", "true"))) {
            Path pdf = Files.writeString(fs.getPath("/source.pdf"), "original");
            String hash = LibraryFiles.documentVersion(pdf);
            LibraryFiles.sealUpload(pdf, hash);
            assertEquals("original", Files.readString(fs.getPath("/originals", hash + ".pdf")));
            assertEquals(hash, LibraryFiles.documentVersion(pdf));
        }
    }

    @Test void stagedUploadPublishesImmutableVersionAndCleansUpOnlyStagedFiles(@TempDir Path root) throws Exception {
        Path stage = Files.createDirectory(root.resolve(".java-upload-test"));
        Path pdf = Files.writeString(stage.resolve("source.pdf"), "original");
        String version = LibraryFiles.documentVersion(pdf);
        LibraryFiles.sealUpload(pdf, version);
        assertTrue(Files.isSameFile(pdf, stage.resolve("originals").resolve(version + ".pdf")));
        assertEquals(version, LibraryFiles.documentVersion(pdf));
        LibraryFiles.discardStage(stage);
        assertFalse(Files.exists(stage));
    }
}
