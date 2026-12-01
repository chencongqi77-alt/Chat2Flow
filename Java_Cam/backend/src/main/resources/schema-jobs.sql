CREATE TABLE IF NOT EXISTS library_job (
    id CHAR(32) PRIMARY KEY,
    owner_key VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
    filename VARCHAR(255) NOT NULL,
    paper_id VARCHAR(191),
    document_version CHAR(64),
    status VARCHAR(24) NOT NULL,
    stage VARCHAR(40) NOT NULL,
    dispatched BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX job_pending (dispatched,status)
) ENGINE=InnoDB;
