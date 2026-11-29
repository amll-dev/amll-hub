--  投稿歌词文件版本表：每次用户上传/编辑器保存/审核员修订都新增一条记录，
--  历史文件永久保留，审核通过/不通过/关闭不再移动或删除对象存储文件。
CREATE TABLE submission_file_versions (
    id            BIGSERIAL PRIMARY KEY,
    submission_id BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    version_no    INTEGER NOT NULL,
    file_name     VARCHAR(255) NOT NULL,
    object_key    VARCHAR(500) NOT NULL,
    kind          VARCHAR(20) NOT NULL DEFAULT 'initial',
    uploader      VARCHAR(100) NOT NULL,
    uploader_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_submission_file_versions_no UNIQUE (submission_id, version_no)
);

CREATE INDEX idx_file_versions_submission ON submission_file_versions(submission_id, version_no DESC);

COMMENT ON TABLE submission_file_versions IS
    '投稿歌词文件版本：每次上传/编辑/修订新增一条，历史版本不覆盖不删除';
COMMENT ON COLUMN submission_file_versions.version_no IS
    '投稿内递增版本号，从 1 开始';
COMMENT ON COLUMN submission_file_versions.file_name IS
    '歌词仓库文件名（GitHub 路径）';
COMMENT ON COLUMN submission_file_versions.object_key IS
    'MinIO 对象 key，历史版本永久保留';
COMMENT ON COLUMN submission_file_versions.kind IS
    'initial=初始文件，upload=投稿者上传新文件，edit=投稿者编辑器保存，revision=审核员修订版';

ALTER TABLE submissions ADD COLUMN current_file_version_id BIGINT;
COMMENT ON COLUMN submissions.current_file_version_id IS
    '当前选中的歌词文件版本（submission_file_versions.id）；为空时回退到 file_name 指向的待审核对象';

--  历史数据回填：每个已有投稿生成一条初始版本记录。
--  approved 的历史文件曾被移动到已通过区，其余仍在待审核区。
INSERT INTO submission_file_versions (
    submission_id, version_no, file_name, object_key, kind, uploader, uploader_info, created_at
)
SELECT
    id,
    1,
    file_name,
    CASE WHEN status = 'approved' THEN 'shtg-lyrics/' || file_name ELSE 'tg-lyrics/' || file_name END,
    'initial',
    submitter,
    submitter_info,
    created_at
FROM submissions
WHERE file_name <> '';

UPDATE submissions s
SET current_file_version_id = v.id
FROM submission_file_versions v
WHERE v.submission_id = s.id
  AND v.version_no = 1
  AND s.current_file_version_id IS NULL;
