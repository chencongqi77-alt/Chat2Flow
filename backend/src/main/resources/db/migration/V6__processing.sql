CREATE TABLE IF NOT EXISTS processing_task (
    task_id CHAR(32) PRIMARY KEY,
    document_id CHAR(32) NOT NULL,
    operation VARCHAR(20) NOT NULL,
    document_version VARCHAR(72) NOT NULL,
    pipeline_version VARCHAR(64) NOT NULL,
    attempt INT NOT NULL DEFAULT 1,
    retries INT NOT NULL DEFAULT 0,
    status VARCHAR(16) NOT NULL DEFAULT 'queued',
    stage VARCHAR(32) NOT NULL DEFAULT 'queued',
    artifact_ref VARCHAR(160),
    error_code VARCHAR(32),
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    INDEX task_document(document_id, operation, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS processing_outbox (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    task_id CHAR(32) NOT NULL,
    attempt INT NOT NULL,
    route VARCHAR(32) NOT NULL,
    payload TEXT NOT NULL,
    available_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    sent_at DATETIME(6),
    UNIQUE KEY outbox_attempt(task_id,attempt,route),
    INDEX outbox_pending(sent_at,available_at,id)
) ENGINE=InnoDB;
