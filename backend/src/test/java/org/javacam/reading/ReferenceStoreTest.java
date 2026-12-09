package org.javacam.reading;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.javacam.Application;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;

@EnabledIfEnvironmentVariable(named="JAVACAM_DB_TEST",matches="1")
class ReferenceStoreTest {
    @Test void replacingSourceAfterPreparationPreservesPriorPublication(@TempDir Path root) throws Exception {
        try (var app = new SpringApplicationBuilder(Application.class).run("--server.port=0","--javacam.data-dir="+root)) {
            String key = "job:" + UUID.randomUUID().toString().replace("-","");
            var reader = Files.writeString(root.resolve("reader.json"), "{}");
            var pdf = Files.writeString(root.resolve("source.pdf"), "old");
            var pack = root.resolve("survey.json");
            var source = new ReferenceService.Snapshot(key, "", "Survey", reader, pdf, false);
            String signature = ReferenceService.signature(source, pack);
            var jdbc = app.getBean(JdbcTemplate.class);
            jdbc.update("INSERT INTO reference_import(source_key, signature) VALUES(?,?)",key,"published");
            try {
                Files.writeString(pdf,"another edition");
                var store = app.getBean(ReferenceStore.class);
                var failure = assertThrows(ResponseStatusException.class,
                        () -> store.publish(source, pack, signature, "stale", List.of(), 0, 0));
                assertEquals(409, failure.getStatusCode().value());
                assertEquals("published", jdbc.queryForObject("SELECT signature FROM reference_import WHERE source_key=?",String.class,key));
            } finally {
                jdbc.update("DELETE FROM reference_import WHERE source_key=?",key);
            }
        }
    }
}
