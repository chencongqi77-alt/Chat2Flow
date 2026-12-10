CREATE TABLE IF NOT EXISTS catalog_cited_work (
    id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    title TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS catalog_cited_work_source (
    work_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    url TEXT NOT NULL,
    FOREIGN KEY (work_id) REFERENCES catalog_cited_work(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS catalog_survey_citation (
    paper_id VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    work_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (paper_id, work_id),
    INDEX citation_by_work (work_id, paper_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS catalog_citation_snapshot (
    id TINYINT PRIMARY KEY,
    fingerprint CHAR(64) NOT NULL
) ENGINE=InnoDB;
INSERT IGNORE INTO catalog_citation_snapshot (id, fingerprint) VALUES (1, '');
