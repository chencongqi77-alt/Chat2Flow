-- Match the binary account identity used by library_user and private document ownership.
ALTER TABLE request_budget MODIFY subject VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
-- Existing pending figure jobs keep the global provider budget until a user requests a retry.
ALTER TABLE figure_analysis ADD COLUMN requested_by VARCHAR(48) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
