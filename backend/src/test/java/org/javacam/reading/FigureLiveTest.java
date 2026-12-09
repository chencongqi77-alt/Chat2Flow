package org.javacam.reading;

import org.javacam.Application;

import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.boot.builder.SpringApplicationBuilder;
import static org.junit.jupiter.api.Assertions.*;

/** Explicit opt-in; may submit a single selected figure to the configured paid vision provider. */
@EnabledIfEnvironmentVariable(named="JAVACAM_LIVE_FIGURE",matches="fig-[0-9]+")
class FigureLiveTest {
    @Test void selectedFigureReachesPersistentTerminalStateAndCachedResultsAreReused() throws Exception {
        var document = System.getenv("JAVACAM_LIVE_JOB");
        var figure = System.getenv("JAVACAM_LIVE_FIGURE");
        try (var ctx = new SpringApplicationBuilder(Application.class).run("--server.port=0","--debug=false")) {
            var service = ctx.getBean(FigureService.class);
            var state = service.state(document,figure,true);
            var deadline = Instant.now().plusSeconds(120);
            while (Instant.now().isBefore(deadline) && ("queued".equals(state.status()) || "running".equals(state.status()))) {
                Thread.sleep(1000);
                state = service.state(document,figure,false);
            }
            assertEquals("ready",state.status(),state.reason());
            var cached = service.state(document,figure,true);
            assertEquals(state.result(),cached.result());
            System.out.println("Verified " + figure + ", page " + cached.result().path("page") + ", nodes "
                    + cached.result().path("graph").path("nodes").size() + ", edges "
                    + cached.result().path("graph").path("edges").size());
        }
    }
}
