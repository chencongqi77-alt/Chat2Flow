package org.javacam.catalog;

import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.ObjectMapper;

/** Two bounded public representations. MySQL remains authoritative during a Redis outage. */
@Component
class PublicCatalogCache {
    private static final Duration TTL = Duration.ofMinutes(5);
    private final StringRedisTemplate redis;
    private final ObjectMapper json;
    private final MeterRegistry metrics;
    private final boolean enabled;
    private final String prefix;
    private final ConcurrentHashMap<String, CompletableFuture<String>> loads = new ConcurrentHashMap<>();
    private volatile UUID generation = UUID.randomUUID();
    private volatile long retryAt;

    PublicCatalogCache(StringRedisTemplate redis, ObjectMapper json, MeterRegistry metrics, CatalogSource source,
                       @Value("${javacam.catalog.cache:false}") boolean enabled) {
        this.redis = redis;
        this.json = json;
        this.metrics = metrics;
        this.enabled = enabled;
        this.prefix = "chat2flow:catalog:v1:" + source.fingerprint + ":";
    }

    void invalidateAfterCommit() {
        if (!enabled) return;
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() {
                generation = UUID.randomUUID();
                count("invalidate");
            }
        });
    }

    String get(String resource, Supplier<?> query) {
        if (!enabled || TransactionSynchronizationManager.isActualTransactionActive())
            return json.writeValueAsString(query.get());
        String key = prefix + generation + ":" + resource;
        if (System.nanoTime() >= retryAt) {
            try {
                String found = redis.opsForValue().get(key);
                if (found != null) {
                    count("hit");
                    return found;
                }
            } catch (DataAccessException unavailable) {
                backoff();
            }
        }
        var loading = new CompletableFuture<String>();
        var concurrent = loads.putIfAbsent(key, loading);
        if (concurrent != null) {
            count("coalesced");
            try { return concurrent.join(); }
            catch (CompletionException failure) {
                if (failure.getCause() instanceof RuntimeException cause) throw cause;
                throw failure;
            }
        }
        try {
            count("load");
            String value = json.writeValueAsString(query.get());
            if (value.length() <= 128 * 1024 && System.nanoTime() >= retryAt) {
                try { redis.opsForValue().set(key, value, TTL); }
                catch (DataAccessException unavailable) { backoff(); }
            }
            loading.complete(value);
            return value;
        } catch (RuntimeException | Error failure) {
            loading.completeExceptionally(failure);
            throw failure;
        } finally {
            loads.remove(key, loading);
        }
    }

    private void backoff() {
        retryAt = System.nanoTime() + Duration.ofSeconds(2).toNanos();
        count("unavailable");
    }

    private void count(String result) {
        metrics.counter("chat2flow.catalog.cache", "result", result).increment();
    }
}
