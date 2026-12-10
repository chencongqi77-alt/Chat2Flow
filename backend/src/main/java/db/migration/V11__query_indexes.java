package db.migration;

import java.sql.Connection;
import java.sql.SQLException;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

/** Idempotent for existing installations that already have one or both indexes. */
public class V11__query_indexes extends BaseJavaMigration {
    @Override public void migrate(Context context) throws SQLException {
        ensure(context.getConnection(), "survey_chat_turn", "chat_recent", "chat_seq,seq");
        ensure(context.getConnection(), "catalog_paper", "catalog_recent", "active,year DESC,id");
    }

    private void ensure(Connection connection, String table, String index, String columns) throws SQLException {
        try (var lookup = connection.prepareStatement("""
                SELECT 1 FROM information_schema.statistics
                WHERE table_schema=DATABASE() AND table_name=? AND index_name=? LIMIT 1
                """)) {
            lookup.setString(1, table);
            lookup.setString(2, index);
            try (var existing = lookup.executeQuery()) {
                if (existing.next()) return;
            }
        }
        try (var statement = connection.createStatement()) {
            statement.execute("CREATE INDEX " + index + " ON " + table + "(" + columns + ")");
        } catch (SQLException failure) {
            // Another instance may have installed this index after the lookup.
            if (failure.getErrorCode() != 1061) throw failure;
        }
    }
}
