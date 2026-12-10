package org.javacam.reading;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;

class FigureTest {
    private final JsonMapper json = JsonMapper.builder().build();

    @Test void requiresVerifiedEvidenceAndExistingEndpoints() {
        var source = json.readTree("""
            {"page":4,"blockIndex":12,"evidence":[{"id":"image","page":4}]}
            """);
        var task = new FigureMapper.Task(1,"document","version","fig-12","parser","running","","","",null);
        var reply = json.readTree("""
            {"documentId":"document","documentVersion":"version","figureId":"fig-12","parserVersion":"parser",
             "page":4,"blockIndex":12,"evidence":[{"id":"image","page":4}],
             "graph":{"nodes":[{"id":"a","label":"A","type":"input","evidenceId":"image","certainty":"observed"},
                               {"id":"b","label":"B","type":"output","evidenceId":"image","certainty":"uncertain"}],
                      "edges":[{"source":"a","target":"b","type":"flow","evidenceId":"image","certainty":"observed"}]}}
            """);
        FigureService.validate(task,reply,source);
        var serialized = json.writeValueAsString(reply);
        for (String invalid : new String[]{serialized.replace("\"target\":\"b\"", "\"target\":\"missing\""),
                serialized.replace("\"documentVersion\":\"version\"", "\"documentVersion\":\"other\""),
                serialized.replace("\"evidenceId\":\"image\"", "\"evidenceId\":\"invented\""),
                serialized.replace("\"page\":4", "\"page\":99")})
            assertThrows(IllegalArgumentException.class, () -> FigureService.validate(task,json.readTree(invalid),source));
    }
}
