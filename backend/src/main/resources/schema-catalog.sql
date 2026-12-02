CREATE TABLE IF NOT EXISTS catalog_import (
    id TINYINT PRIMARY KEY,
    fingerprint CHAR(64) NOT NULL,
    imported_at DATETIME(6)
) ENGINE=InnoDB;
INSERT IGNORE INTO catalog_import (id, fingerprint) VALUES (1, '');

CREATE TABLE IF NOT EXISTS catalog_topic (
    id VARCHAR(191) COLLATE utf8mb4_bin PRIMARY KEY,
    parent_id VARCHAR(191) COLLATE utf8mb4_bin,
    name VARCHAR(256) NOT NULL,
    name_zh VARCHAR(256) NOT NULL,
    number VARCHAR(32) NOT NULL,
    position_index INT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    FOREIGN KEY (parent_id) REFERENCES catalog_topic(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS catalog_paper (
    id VARCHAR(191) COLLATE utf8mb4_bin PRIMARY KEY,
    title VARCHAR(1024) NOT NULL,
    year SMALLINT NOT NULL,
    url TEXT NOT NULL,
    pdf TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    INDEX catalog_pub_year (active, year, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS catalog_paper_evidence (
    paper_id VARCHAR(191) COLLATE utf8mb4_bin PRIMARY KEY,
    data JSON NOT NULL,
    FOREIGN KEY (paper_id) REFERENCES catalog_paper(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per topic/paper. position_index retains the source order of direct tags.
CREATE TABLE IF NOT EXISTS catalog_membership (
    topic_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    paper_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    direct BOOLEAN NOT NULL,
    position_index INT NOT NULL,
    PRIMARY KEY (topic_id, paper_id),
    INDEX catalog_paper_tags (paper_id, direct, position_index),
    FOREIGN KEY (topic_id) REFERENCES catalog_topic(id),
    FOREIGN KEY (paper_id) REFERENCES catalog_paper(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS catalog_recommendation (
    topic_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    paper_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    rank_index INT NOT NULL,
    PRIMARY KEY (topic_id, paper_id),
    FOREIGN KEY (topic_id,paper_id) REFERENCES catalog_membership(topic_id,paper_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS catalog_paper_label (
    paper_id VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    label VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    PRIMARY KEY (paper_id, label),
    INDEX catalog_label_lookup (label, paper_id),
    FOREIGN KEY (paper_id) REFERENCES catalog_paper(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS operation_audit (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    actor VARCHAR(191) NOT NULL,
    method VARCHAR(8) NOT NULL,
    route VARCHAR(256) NOT NULL,
    status SMALLINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
