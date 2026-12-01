CREATE TABLE IF NOT EXISTS page_index (
    document_version CHAR(64) CHARACTER SET ascii NOT NULL,
    parser_version VARCHAR(128) CHARACTER SET ascii NOT NULL,
    page_data JSON NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (document_version, parser_version)
) ENGINE=InnoDB;
