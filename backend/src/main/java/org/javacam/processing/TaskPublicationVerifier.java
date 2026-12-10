package org.javacam.processing;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.LinkOption;
import java.util.Set;
import java.util.List;
import org.javacam.document.LibraryFiles;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

final class TaskPublicationVerifier {
    private final LibraryFiles files;
    private final ObjectMapper json;

    TaskPublicationVerifier(LibraryFiles files, ObjectMapper json) {
        this.files=files;
        this.json=json;
    }

    static void checkInput(String id,String op,String version,String pipeline) {
        if (!LibraryFiles.isJobId(id) || !Set.of("parse","survey-map","evolution","summary").contains(op)
                || !(version.matches("[0-9a-f]{64}") || (op.equals("parse") && version.equals("catalog:"+id)))
                || !(op.equals("parse") ? pipeline.equals("parse-v1") : pipeline.matches("[0-9a-f]{64}")))
            throw new IllegalArgumentException("Invalid task input");
    }

    static void validateEnvelope(JsonNode e) {
        if (e == null) throw new IllegalArgumentException("Empty result envelope");
        String key=e.path("taskId").asString(""), op=e.path("operation").asString(""),
                status=e.path("status").asString(""), stage=e.path("stage").asString("");
        if (!e.isObject() || !LibraryFiles.isJobId(key) || !e.path("schemaVersion").isInt() || e.path("schemaVersion").asInt()!=1
                || !e.path("attempt").isInt() || e.path("attempt").asInt()<1
                || !Set.of("running","succeeded","failed").contains(status))
            throw new IllegalArgumentException("Invalid result envelope");
        var fields=new java.util.HashSet<>(Set.of("schemaVersion","documentId","documentVersion","pipelineVersion",
                "taskId","operation","attempt","status","stage"));
        if (status.equals("failed")) fields.addAll(Set.of("errorCode","retryable"));
        if (status.equals("succeeded")) {
            fields.add("artifactRef");
            if (e.has("next")) fields.add("next");
        }
        if (!fields.equals(e.propertyNames())) throw new IllegalArgumentException("Unexpected event fields");
        for (String field : fields) {
            if (!Set.of("schemaVersion","attempt","retryable","next").contains(field) && !e.path(field).isString())
                throw new IllegalArgumentException("Invalid field type");
        }
        checkInput(e.path("documentId").asString(""), op, e.path("documentVersion").asString(""),
                e.path("pipelineVersion").asString(""));
        if (status.equals("running") && !stage.equals(op)
                || status.equals("failed") && (!stage.equals("failed") || !e.path("retryable").isBoolean()
                    || !Set.of("INVALID_INPUT","STALE_INPUT","PROCESSING_ERROR").contains(e.path("errorCode").asString("")))
                || status.equals("succeeded") && !stage.equals("ready"))
            throw new IllegalArgumentException("Invalid result stage");
        if (e.has("next")) {
            var next = e.path("next");
            String successor = next.path("operation").asString("");
            if (!next.isObject() || !next.propertyNames().equals(Set.of("operation","pipelineVersion","documentVersion"))
                    || !List.of("operation","pipelineVersion","documentVersion").stream().allMatch(field -> next.path(field).isString())
                    || !(op.equals("parse") && successor.equals("survey-map") || op.equals("survey-map") && successor.equals("evolution")))
                throw new IllegalArgumentException("Invalid successor");
            checkInput(e.path("documentId").asString(""), successor, next.path("documentVersion").asString(""),
                    next.path("pipelineVersion").asString(""));
        }
    }

    /** Validate worker-controlled references outside the MySQL transaction before committing success. */
    JsonNode verify(JsonNode event) throws java.io.IOException {
        validateEnvelope(event);
        if (!event.path("status").asString("").equals("succeeded")) return event;
        String doc=event.path("documentId").asString(""), task=event.path("taskId").asString("");
        int attempt=event.path("attempt").asInt(0);
        String relative=doc+"/publications/"+task+"/"+attempt+".json";
        if (!relative.equals(event.path("artifactRef").asString("")))
            throw new IllegalArgumentException("Invalid artifact reference");
        Path root=files.workspace(), folder=root.resolve(doc), pubs=folder.resolve("publications"), run=pubs.resolve(task);
        Path receipt=run.resolve(attempt+".json"), snapshot=run.resolve(attempt+".artifact.json"), pdf=folder.resolve("source.pdf");
        if (Files.isSymbolicLink(folder) || Files.isSymbolicLink(pubs) || Files.isSymbolicLink(run))
            throw new IllegalArgumentException("Invalid publication location");
        for (Path file:java.util.List.of(receipt,snapshot,pdf))
            if (!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS)) return failedPublication(event);
        if (Files.size(receipt)>4096) return failedPublication(event);
        JsonNode record;
        try { record=json.readTree(receipt.toFile()); }
        catch (tools.jackson.core.JacksonException damaged) { return failedPublication(event); }
        if (record==null || !record.isObject()) return failedPublication(event);
        String hash=record.path("documentVersion").asString("");
        String source=event.path("documentVersion").asString("");
        if (!record.path("artifact").asString("").equals("publications/"+task+"/"+attempt+".artifact.json")
                || !record.path("pipelineVersion").asString("").equals(event.path("pipelineVersion").asString(""))
                || !(source.equals(hash) || source.equals("catalog:"+doc))
                || event.has("next") && !hash.equals(event.path("next").path("documentVersion").asString(""))
                || !hash.equals(LibraryFiles.documentVersion(pdf))
                || !record.path("sha256").asString("").equals(LibraryFiles.documentVersion(snapshot)))
            return failedPublication(event);
        return event;
    }

    private ObjectNode failedPublication(JsonNode event) {
        var failed=(ObjectNode)event.deepCopy();
        failed.remove("artifactRef");
        failed.remove("next");
        return failed.put("status","failed").put("stage","failed").put("errorCode","STALE_INPUT").put("retryable",false);
    }

}
