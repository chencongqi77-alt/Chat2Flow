CREATE TABLE IF NOT EXISTS request_budget (
    usage_day DATE NOT NULL,
    subject VARCHAR(191) NOT NULL,
    category VARCHAR(24) NOT NULL,
    consumed BIGINT NOT NULL,
    PRIMARY KEY (usage_day,subject,category)
);
