package org.javacam.config;

import java.sql.SQLException;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Additive upgrade for databases created before the cursor and recent-catalogue queries. */
@Component
class QueryIndexes implements SmartInitializingSingleton {
    private final JdbcTemplate jdbc;

    QueryIndexes(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @Override public void afterSingletonsInstantiated() {
        ensure("survey_chat_turn", "chat_recent", "chat_seq,seq");
        ensure("catalog_paper", "catalog_recent", "active,year DESC,id");
    }

    private void ensure(String table, String index, String columns) {
        jdbc.execute((ConnectionCallback<Void>) connection -> {
            try (var lookup = connection.prepareStatement("""
                    SELECT 1 FROM information_schema.statistics
                    WHERE table_schema=DATABASE() AND table_name=? AND index_name=? LIMIT 1
                    """)) {
                lookup.setString(1, table);
                lookup.setString(2, index);
                try (var existing = lookup.executeQuery()) {
                    if (existing.next()) return null;
                }
            }
            try (var statement = connection.createStatement()) {
                statement.execute("CREATE INDEX " + index + " ON " + table + "(" + columns + ")");
            } catch (SQLException failure) {
                // Another instance may have installed this index after the lookup.
                if (failure.getErrorCode() != 1061) throw failure;
            }
            return null;
        });
    }
}
