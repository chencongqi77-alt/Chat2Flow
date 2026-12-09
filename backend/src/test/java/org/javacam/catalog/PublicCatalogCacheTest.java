package org.javacam.catalog;

import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.javacam.Application;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;

@EnabledIfEnvironmentVariable(named="JAVACAM_REDIS_TEST",matches="1")
class PublicCatalogCacheTest {
    @Test void reusesPublishedResultAndInvalidatesOnlyOnCommit() {
        try (var app = new SpringApplicationBuilder(Application.class).run("--server.port=0","--javacam.catalog.cache=true")) {
            var cache = app.getBean(PublicCatalogCache.class);
            var tx = new TransactionTemplate(app.getBean(PlatformTransactionManager.class));
            var loads = new AtomicInteger();
            java.util.function.Supplier<Object> query = () -> Map.of("revision", loads.incrementAndGet());
            String first = cache.get("taxonomy", query);
            assertEquals(first, cache.get("taxonomy", query));
            tx.executeWithoutResult(s -> { cache.invalidateAfterCommit(); s.setRollbackOnly(); });
            assertEquals(first, cache.get("taxonomy", query));
            tx.executeWithoutResult(s -> cache.invalidateAfterCommit());
            assertNotEquals(first, cache.get("taxonomy", query));
            assertEquals(2, loads.get());
        }
    }
}
