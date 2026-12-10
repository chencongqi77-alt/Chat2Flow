package org.javacam.processing;

import java.nio.file.Files;
import java.nio.file.Path;
import org.javacam.document.LibraryFiles;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

class TaskPublicationVerifierTest {
    @TempDir Path directory;
    final ObjectMapper json = new ObjectMapper();
    final String doc = "a".repeat(32), task = "b".repeat(32);
    TaskPublicationVerifier verifier;
    ObjectNode event;
    Path receipt, snapshot, original;

    @BeforeEach void publication() throws Exception {
        var files = new LibraryFiles(directory.toString());
        verifier = new TaskPublicationVerifier(files,json);
        var folder = files.workspace().resolve(doc);
        var run = Files.createDirectories(folder.resolve("publications").resolve(task));
        original = Files.writeString(folder.resolve("source.pdf"), "test original");
        snapshot = Files.writeString(run.resolve("1.artifact.json"), "test publication");
        receipt = run.resolve("1.json");
        String version = LibraryFiles.documentVersion(original);
        json.writeValue(receipt.toFile(),json.createObjectNode().put("documentVersion", version)
                .put("pipelineVersion","parse-v1").put("artifact",folder.relativize(snapshot).toString())
                .put("sha256",LibraryFiles.documentVersion(snapshot)));
        event = json.createObjectNode().put("schemaVersion",1).put("documentId",doc).put("taskId",task)
                .put("attempt",1).put("operation","parse").put("pipelineVersion","parse-v1")
                .put("documentVersion","catalog:"+doc).put("artifactRef",files.workspace().relativize(receipt).toString())
                .put("status","succeeded").put("stage","ready");
        event.putObject("next").put("operation","survey-map").put("pipelineVersion","c".repeat(64)).put("documentVersion",version);
    }

    @Test void acceptsCatalogReceiptAndBoundSuccessor() throws Exception { assertEquals(event,verifier.verify(event)); }

    @Test void successorMustUseReceiptDigestEvenForCatalogInput() throws Exception {
        ((ObjectNode)event.get("next")).put("documentVersion","0".repeat(64));
        var result = verifier.verify(event);
        assertEquals("STALE_INPUT",result.path("errorCode").asString());
        assertFalse(result.has("next"));
    }

    @Test void malformedSuccessCannotBecomeCommittedFailure() throws Exception {
        Files.delete(receipt);
        event.put("retryable",true);
        assertThrows(IllegalArgumentException.class,()->verifier.verify(event));
    }

    @Test void checksStructureOfSuccessorBeforeReadingFiles() throws Exception {
        Files.delete(receipt);
        ((ObjectNode)event.get("next")).put("additional",1);
        assertThrows(IllegalArgumentException.class,()->verifier.verify(event));
    }

    @Test void numericDigestCannotBeCoercedIntoAValidString() throws Exception {
        ((ObjectNode)event.get("next")).put("documentVersion",new java.math.BigInteger("1".repeat(64)));
        assertThrows(IllegalArgumentException.class,()->verifier.verify(event));
    }

    @Test void changedSnapshotFailsVerification() throws Exception {
        Files.writeString(snapshot,"different publication");
        assertEquals("failed",verifier.verify(event).path("status").asString());
    }

    @Test void changedOriginalFailsVerification() throws Exception {
        Files.writeString(original,"different original");
        assertEquals("failed",verifier.verify(event).path("status").asString());
    }
}
