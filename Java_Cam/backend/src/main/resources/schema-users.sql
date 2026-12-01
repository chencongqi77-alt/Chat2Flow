CREATE TABLE IF NOT EXISTS library_user (
    username VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin PRIMARY KEY,
    password_hash VARCHAR(100) NOT NULL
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
