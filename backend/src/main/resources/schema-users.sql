CREATE TABLE IF NOT EXISTS library_user (
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,
    password_hash VARCHAR(100) NOT NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS personal_workbench (
    id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    title VARCHAR(120) NOT NULL,
    source_url VARCHAR(2048) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL,
    topic_count INT NOT NULL,
    paper_count INT NOT NULL,
    map_data JSON NOT NULL,
    INDEX personal_workbench_recent (username,created_at,id),
    FOREIGN KEY (username) REFERENCES library_user(username) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS personal_workbench_attachment (
    workbench_id CHAR(36) CHARACTER SET ascii NOT NULL,
    id CHAR(36) CHARACTER SET ascii NOT NULL,
    position_index SMALLINT UNSIGNED NOT NULL,
    name VARCHAR(160) NOT NULL,
    media_type VARCHAR(128) CHARACTER SET ascii NOT NULL,
    byte_count INT UNSIGNED NOT NULL,
    content MEDIUMBLOB NOT NULL,
    PRIMARY KEY (workbench_id,id),
    UNIQUE KEY workbench_attachment_position (workbench_id,position_index),
    FOREIGN KEY (workbench_id) REFERENCES personal_workbench(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS personal_workbench_organization (
    workbench_id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    state VARCHAR(16) NOT NULL DEFAULT 'queued',
    error VARCHAR(500),
    lease_token CHAR(36) CHARACTER SET ascii,
    lease_until TIMESTAMP(6) NULL,
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX workbench_organization_queue (state,lease_until,updated_at),
    FOREIGN KEY (workbench_id) REFERENCES personal_workbench(id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS personal_workbench_organization_draft (
    workbench_id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    draft_id CHAR(36) CHARACTER SET ascii NOT NULL,
    proposals JSON NOT NULL,
    selected_id VARCHAR(100) CHARACTER SET ascii,
    FOREIGN KEY (workbench_id) REFERENCES personal_workbench_organization(workbench_id) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS reading_record (
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    job_id CHAR(32) NOT NULL,
    document_version CHAR(64) NOT NULL,
    physical_page INT NOT NULL,
    note TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (username,job_id,document_version),
    FOREIGN KEY (username) REFERENCES library_user(username)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS reading_history (
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    job_id CHAR(32) NOT NULL,
    opened_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (username,job_id),
    FOREIGN KEY (username) REFERENCES library_user(username) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS reading_history_card (
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    job_id CHAR(32) NOT NULL,
    title VARCHAR(160),
    description VARCHAR(2000),
    hidden BOOLEAN NOT NULL DEFAULT FALSE,
    opened_at TIMESTAMP(6) NULL,
    PRIMARY KEY (username,job_id),
    FOREIGN KEY (username) REFERENCES library_user(username) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS topic_report (
    sequence_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    job_id CHAR(32) CHARACTER SET ascii NOT NULL,
    id CHAR(36) CHARACTER SET ascii NOT NULL,
    document_version CHAR(64) CHARACTER SET ascii NOT NULL,
    topic VARCHAR(500) NOT NULL,
    intent TEXT NOT NULL,
    status VARCHAR(16) NOT NULL,
    result JSON,
    failure VARCHAR(500),
    lease_token CHAR(36) CHARACTER SET ascii,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY report_request (username,job_id,id),
    INDEX report_history (username,job_id,sequence_id),
    INDEX report_queue (status,updated_at),
    FOREIGN KEY (username) REFERENCES library_user(username)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS survey_chat (
    seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    job_id CHAR(32) CHARACTER SET ascii NOT NULL,
    id CHAR(36) CHARACTER SET ascii NOT NULL,
    document_version CHAR(64) CHARACTER SET ascii NOT NULL,
    title VARCHAR(100) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY chat_owner (username,job_id,id),
    INDEX chat_history (username,job_id,updated_at),
    FOREIGN KEY (username) REFERENCES library_user(username)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS survey_chat_turn (
    seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    chat_seq BIGINT UNSIGNED NOT NULL,
    id CHAR(36) CHARACTER SET ascii NOT NULL,
    request_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    prompt TEXT NOT NULL,
    skill VARCHAR(16),
    section_ids JSON NOT NULL,
    status VARCHAR(16) NOT NULL,
    answer MEDIUMTEXT,
    sources JSON,
    failure VARCHAR(500),
    lease_token CHAR(36) CHARACTER SET ascii,
    leased_at TIMESTAMP NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    finished_at TIMESTAMP(6) NULL,
    UNIQUE KEY chat_request (chat_seq,id),
    INDEX chat_queue(status,leased_at),
    FOREIGN KEY(chat_seq) REFERENCES survey_chat(seq) ON DELETE CASCADE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS survey_chat_image (
    id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    turn_seq BIGINT UNSIGNED NOT NULL,
    position_in_turn SMALLINT NOT NULL,
    name VARCHAR(160) NOT NULL,
    mime_type VARCHAR(20) NOT NULL,
    image MEDIUMBLOB NOT NULL,
    UNIQUE KEY chat_image_order(turn_seq,position_in_turn),
    FOREIGN KEY(turn_seq) REFERENCES survey_chat_turn(seq) ON DELETE CASCADE
) ENGINE=InnoDB;
