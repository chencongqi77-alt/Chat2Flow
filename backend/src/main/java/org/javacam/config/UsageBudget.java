package org.javacam.config;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

@Service
class UsageBudget {
    private final JdbcTemplate db;
    private final long globalTasks;
    UsageBudget(JdbcTemplate db, @org.springframework.beans.factory.annotation.Value("${GLOBAL_DAILY_TASKS:3000}") long globalTasks) {
        this.db = db;
        this.globalTasks = globalTasks;
    }

    @Transactional
    public void admit(String user, long bytes, long uploadLimit, long tasks, long models, boolean modelRequest) {
        reserve("", "all-tasks", 1, globalTasks);
        reserve(user, "tasks", 1, tasks);
        reserve(user, "upload-bytes", bytes, uploadLimit);
        if (modelRequest) reserve(user, "model-requests", 1, models);
    }

    private void reserve(String user, String category, long amount, long ceiling) {
        if (amount <= 0) return;
        db.update("INSERT IGNORE INTO request_budget VALUES (UTC_DATE(),?,?,0)", user, category);
        int changed = db.update("""
                UPDATE request_budget SET consumed=consumed+?
                WHERE usage_day=UTC_DATE() AND subject=? AND category=? AND consumed<=?
                """, amount,user,category,ceiling-amount);
        if (changed != 1) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "已达到当日使用额度");
    }

    @Scheduled(cron="0 15 1 * * *", zone="UTC")
    void expire() { db.update("DELETE FROM request_budget WHERE usage_day < UTC_DATE() - INTERVAL 2 DAY"); }
}
