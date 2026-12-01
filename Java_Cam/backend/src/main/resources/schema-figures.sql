CREATE TABLE IF NOT EXISTS figure_analysis (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    document_id CHAR(32) CHARACTER SET ascii NOT NULL,
    document_version CHAR(64) CHARACTER SET ascii NOT NULL,
    figure_id VARCHAR(32) CHARACTER SET ascii NOT NULL,
    parser_version VARCHAR(191) NOT NULL,
    status VARCHAR(16) NOT NULL,
    evidence JSON NOT NULL,
    result JSON,
    failure VARCHAR(255),
    lease_token CHAR(36),
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY document_figure_version (document_id,document_version,figure_id,parser_version),
    KEY pending_figure (status,updated_at)
) ENGINE=InnoDB;
