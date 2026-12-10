CREATE TABLE IF NOT EXISTS reference_import (
    source_key VARCHAR(220) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    paper_id VARCHAR(191),
    title TEXT,
    document_version VARCHAR(96),
    signature VARCHAR(255) NOT NULL DEFAULT '',
    provenance VARCHAR(64),
    status VARCHAR(24) NOT NULL DEFAULT 'pending',
    reported_count INT,
    source_count INT NOT NULL DEFAULT 0,
    imported_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS reference_edge (
    source_key VARCHAR(220) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    ordinal_no INT NOT NULL,
    target_id VARCHAR(550) NOT NULL,
    direction VARCHAR(16) NOT NULL DEFAULT 'references',
    group_id VARCHAR(240) NOT NULL,
    group_label VARCHAR(512) NOT NULL,
    title TEXT NOT NULL,
    entry MEDIUMTEXT NOT NULL,
    url TEXT,
    catalog_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
    evidence JSON NOT NULL,
    PRIMARY KEY (source_key, ordinal_no),
    KEY reference_group (source_key, group_id, ordinal_no),
    KEY reference_catalog_target (catalog_id),
    FOREIGN KEY (source_key) REFERENCES reference_import(source_key) ON DELETE CASCADE
) ENGINE=InnoDB;
