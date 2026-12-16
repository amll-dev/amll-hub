-- 公开主页 GitHub 歌词需要按文件名批量判断是否已存在站内投稿/文件版本记录，
-- 之前 submissions.file_name 与 submission_file_versions.file_name 均无索引，
-- 每次列表请求都会退化成全表扫。
CREATE INDEX IF NOT EXISTS idx_submissions_file_name
    ON submissions (file_name);

CREATE INDEX IF NOT EXISTS idx_file_versions_file_name
    ON submission_file_versions (file_name);
