-- 数据库初始化脚本
BEGIN;

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 社区搜索使用 ILIKE '%kw%'，需要 trigram 扩展建立 GIN 索引
CREATE EXTENSION IF NOT EXISTS pg_trgm;

--  歌曲主表
CREATE TABLE songs (
    id                       BIGSERIAL PRIMARY KEY,
    music_name               JSONB NOT NULL DEFAULT '[]',
    album                    JSONB NOT NULL DEFAULT '[]',
    isrc                     TEXT,
    raw_lyric_file           VARCHAR(255) NOT NULL UNIQUE,
    minio_path               VARCHAR(500) NOT NULL,
    lyric_text               TEXT,
    ttml_author_github       VARCHAR(50),
    ttml_author_github_login VARCHAR(100),
    word_count               INT NOT NULL DEFAULT 0,
    line_count               INT NOT NULL DEFAULT 0,
    is_deleted               BOOLEAN NOT NULL DEFAULT FALSE,
    commit_timestamp         BIGINT,
    commit_time              TIMESTAMPTZ,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_songs_music_name      ON songs USING GIN(music_name);
CREATE INDEX idx_songs_album           ON songs USING GIN(album);
CREATE INDEX idx_songs_commit_timestamp ON songs(commit_timestamp DESC);
CREATE INDEX idx_songs_commit_time     ON songs(commit_time DESC);

CREATE TRIGGER trg_songs_updated_at
    BEFORE UPDATE ON songs
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  艺术家表
CREATE TABLE artists (
    id          BIGSERIAL PRIMARY KEY,
    name        VARCHAR(255) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_artists_name ON artists(name);

--  歌曲-艺术家关联表
CREATE TABLE song_artists (
    id          BIGSERIAL PRIMARY KEY,
    song_id     BIGINT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    artist_id   BIGINT NOT NULL REFERENCES artists(id) ON DELETE CASCADE
);

CREATE INDEX idx_song_artists_song_artist ON song_artists(song_id, artist_id);

--  平台 ID 映射表
CREATE TABLE platform_mappings (
    id          BIGSERIAL PRIMARY KEY,
    song_id     BIGINT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    platform    VARCHAR(50) NOT NULL,
    platform_id VARCHAR(100) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一首歌内不允许重复映射
CREATE UNIQUE INDEX uq_platform_mappings_song_platform_id
    ON platform_mappings(song_id, platform, platform_id);
COMMENT ON INDEX uq_platform_mappings_song_platform_id IS '同一歌曲内平台 ID 唯一；不同版本可共享（历史版本关联依赖）';

-- 反向查找：按平台 ID 找歌曲
CREATE INDEX idx_pm_platform_id ON platform_mappings(platform, platform_id);

--  同步状态表
CREATE TABLE sync_state (
    key   VARCHAR(50) PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT INTO sync_state (key, value) VALUES ('last_synced_commit', '');
INSERT INTO sync_state (key, value) VALUES ('last_synced_at', '');

--  同步历史表
CREATE TABLE sync_history (
    id              BIGSERIAL PRIMARY KEY,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ,
    previous_commit VARCHAR(40),
    target_commit   VARCHAR(40) NOT NULL,
    status          VARCHAR(20) NOT NULL,
    added_count     INT NOT NULL DEFAULT 0,
    updated_count   INT NOT NULL DEFAULT 0,
    deleted_count   INT NOT NULL DEFAULT 0,
    error_message   TEXT,
    triggered_by    VARCHAR(20) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_history_time ON sync_history(started_at DESC);

--  同步进度表
CREATE TABLE sync_progress (
    id              BIGSERIAL PRIMARY KEY,
    sync_history_id BIGINT NOT NULL REFERENCES sync_history(id) ON DELETE CASCADE,
    total           INT NOT NULL DEFAULT 0,
    downloaded      INT NOT NULL DEFAULT 0,
    failed          INT NOT NULL DEFAULT 0,
    current_file    VARCHAR(255),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_progress_history ON sync_progress(sync_history_id);

--  无歌曲记录表

CREATE TABLE not_found_requests (
    id               BIGSERIAL PRIMARY KEY,
    platform         VARCHAR(20) NOT NULL,
    platform_id      VARCHAR(100) NOT NULL,
    song_name        VARCHAR(255),
    request_count    INT NOT NULL DEFAULT 1,
    first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    daily_requests   JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_request_ip VARCHAR(50),
    category         VARCHAR(20) NOT NULL DEFAULT 'unknown',
    artists          VARCHAR(500),
    cover            VARCHAR(500),
    album            VARCHAR(255),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, platform_id)
);

COMMENT ON TABLE not_found_requests IS '无歌词记录表';
COMMENT ON COLUMN not_found_requests.category IS 'pure_music/cloud_music 白名单保留，not_found 每周清空';
COMMENT ON COLUMN not_found_requests.artists IS '歌手名';
COMMENT ON COLUMN not_found_requests.cover IS '封面 URL';
COMMENT ON COLUMN not_found_requests.album IS '专辑名';

-- 009：UNIQUE(platform, platform_id) 已自带索引，不再建重复的单列组合索引
CREATE INDEX idx_not_found_count       ON not_found_requests(request_count DESC);
CREATE INDEX idx_not_found_category    ON not_found_requests(category);
CREATE INDEX idx_not_found_last_seen   ON not_found_requests(last_seen_at DESC);

CREATE TRIGGER trg_not_found_updated_at
    BEFORE UPDATE ON not_found_requests
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  无歌词请求的每日 IP 明细
CREATE TABLE not_found_request_daily (
    id          BIGSERIAL PRIMARY KEY,
    platform    VARCHAR(20)  NOT NULL,
    platform_id VARCHAR(100) NOT NULL,
    day         DATE         NOT NULL DEFAULT CURRENT_DATE,
    ip          VARCHAR(50)  NOT NULL,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (platform, platform_id, day, ip)
);

CREATE INDEX idx_nfrd_day ON not_found_request_daily(day);

--  纯音乐白名单表
CREATE TABLE pure_music_whitelist (
    id           BIGSERIAL PRIMARY KEY,
    platform     VARCHAR(20) NOT NULL,
    platform_id  VARCHAR(100) NOT NULL,
    song_name    VARCHAR(255),
    reason       VARCHAR(255),
    detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    detected_by  VARCHAR(50),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, platform_id)
);

--  云盘音乐白名单表
CREATE TABLE cloud_music_whitelist (
    id           BIGSERIAL PRIMARY KEY,
    platform     VARCHAR(20) NOT NULL,
    platform_id  VARCHAR(100) NOT NULL,
    song_name    VARCHAR(255),
    reason       VARCHAR(255),
    detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    detected_by  VARCHAR(50),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, platform_id)
);

--  投稿主表
CREATE TABLE submissions (
    id                    BIGSERIAL PRIMARY KEY,
    title                 VARCHAR(200)  NOT NULL DEFAULT '',
    artist                VARCHAR(200)  NOT NULL DEFAULT '',
    album                 VARCHAR(200)  NOT NULL DEFAULT '',
    ncm_id                VARCHAR(50)   NOT NULL DEFAULT '',
    qq_id                 VARCHAR(50)   NOT NULL DEFAULT '',
    am_id                 VARCHAR(50)   NOT NULL DEFAULT '',
    spotify_id            VARCHAR(50)   NOT NULL DEFAULT '',
    file_name             VARCHAR(255)  NOT NULL DEFAULT '',
    notes                 VARCHAR(2000) NOT NULL DEFAULT '',
    tags                  JSONB         NOT NULL DEFAULT '[]'::jsonb,
    metadata              JSONB         NOT NULL DEFAULT '{}'::jsonb,
    language              VARCHAR(10)   NOT NULL DEFAULT 'others',
    languages             JSONB         NOT NULL DEFAULT '[]'::jsonb,
    is_unrearranged       BOOLEAN       NOT NULL DEFAULT FALSE,
    unrearranged_reason   VARCHAR(500)  NOT NULL DEFAULT '',
    --  submission_type：投稿类型。new=新歌词提交；revision=修正已有歌词
    --     （以曲库现有歌词为基线，提交时生成差异快照）。
    submission_type       VARCHAR(20)   NOT NULL DEFAULT 'new',
    --  target_song_id / target_raw_lyric_file：修正投稿指向的曲库歌曲与原歌词文件，仅 revision 有值。
    target_song_id        BIGINT,
    target_raw_lyric_file VARCHAR(255)  NOT NULL DEFAULT '',
    --  diff_snapshot：修正投稿提交时由前端内置 diff 工具生成的差异快照
    --     （统计/行级明细/元数据变更/目标歌曲），详情页直接读取渲染。
    diff_snapshot         JSONB         NOT NULL DEFAULT '{}'::jsonb,
    status                VARCHAR(20)   NOT NULL DEFAULT 'pending',
    --  is_first_submission：提交时投稿人名下还没有任何 approved 投稿则置 TRUE，
    --     即「首篇通过之前提交的每一篇都算首次」（可同时存在多篇）。
    --     一经写入不再变动：后续通过/被拒/关闭都不回改，历史数据也不回填。
    is_first_submission   BOOLEAN       NOT NULL DEFAULT FALSE,
    submitter             VARCHAR(100)  NOT NULL,
    submitter_info        JSONB         NOT NULL DEFAULT '{}'::jsonb,
    provider              VARCHAR(20)   NOT NULL DEFAULT 'casdoor',
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    file_updated_at       TIMESTAMPTZ,
    revision_requested_at TIMESTAMPTZ,
    closed_at             TIMESTAMPTZ,
    closed_by             VARCHAR(100),
    closed_by_info        JSONB,
    reviewer              VARCHAR(100),
    --  reviewer_info：当前/最近一位审核员的信息（username/displayName/avatar），
    --      审核占用（reviewing）时写入，供详情页与审核中心展示“谁在审核”。
    reviewer_info         JSONB,
    reviewed_at           TIMESTAMPTZ,
    review_comment        TEXT,
    --  review_lease_at：审核占用心跳时间。reviewing 状态下由审核员详情页定时刷新，
    --      超过租约时长（默认 3 分钟）未刷新视为已离开，由后台任务回退为 pending。
    review_lease_at       TIMESTAMPTZ,
    revision_file_key     VARCHAR(500)  NOT NULL DEFAULT '',
    revision_metadata     JSONB         NOT NULL DEFAULT '{}'::jsonb,
    revision_ttml         TEXT,
    revision_at           TIMESTAMPTZ,
    revision_reviewer     VARCHAR(100),
    revision_reviewer_info JSONB,
    -- 当前选中的歌词文件版本（submission_file_versions.id）；为空时回退到 file_name 指向的待审核对象
    current_file_version_id BIGINT
);

COMMENT ON COLUMN submissions.status IS
    '投稿状态：draft/pending/reviewing/revised/need_revision/missing_audio/approved/rejected/closed。revised 表示审核员已提交修订版，等待投稿者确认';
COMMENT ON COLUMN submissions.revision_file_key IS
    '审核员修订版 TTML 的对象存储 key；为空表示本次审核未上传修订文件';
COMMENT ON COLUMN submissions.revision_ttml IS
    '审核员修订版 TTML 原文，用于详情页对比展示与导出';
COMMENT ON COLUMN submissions.revision_metadata IS
    '审核员修正后的 TTML metadata（snake_case 序列化格式）';
COMMENT ON COLUMN submissions.review_lease_at IS
    '审核占用心跳时间；reviewing 状态下由审核员详情页定时刷新，超时未刷新由后台任务回退为 pending';
COMMENT ON COLUMN submissions.reviewer_info IS
    '审核员信息（username/displayName/avatar），审核占用或审核结论时写入';
COMMENT ON COLUMN submissions.is_first_submission IS
    '是否为「首篇通过审核之前」提交的投稿；提交时判定，事后不回改，历史数据不回填';
COMMENT ON COLUMN submissions.submission_type IS
    '投稿类型：new=新歌词提交，revision=修正已有歌词';
COMMENT ON COLUMN submissions.target_song_id IS
    '修正投稿指向的曲库歌曲 id（songs.id），仅 revision 有值';
COMMENT ON COLUMN submissions.target_raw_lyric_file IS
    '修正投稿指向的原歌词文件名（raw-lyrics 目录），仅 revision 有值';
COMMENT ON COLUMN submissions.diff_snapshot IS
    '修正投稿提交时的差异快照（统计/行级明细/元数据变更/目标歌曲），由前端内置 diff 工具生成';

CREATE INDEX idx_submissions_submitter       ON submissions(submitter);
CREATE INDEX idx_submissions_status          ON submissions(status);
CREATE INDEX idx_submissions_language        ON submissions(language);
CREATE INDEX idx_submissions_submission_type ON submissions(submission_type);
-- 多选语言筛选用 GIN 索引
CREATE INDEX idx_submissions_languages       ON submissions USING GIN (languages);
CREATE INDEX idx_submissions_created         ON submissions(created_at DESC);
CREATE INDEX idx_submissions_status_created  ON submissions(status, created_at DESC);
--  公开主页投稿列表：按用户 + 状态 + 时间倒序
CREATE INDEX idx_submissions_submitter_status_created ON submissions(submitter, status, created_at DESC);
CREATE INDEX idx_submissions_search ON submissions
    USING gin (to_tsvector('simple',
        coalesce(title,'') || ' ' ||
        coalesce(artist,'') || ' ' ||
        coalesce(album,'') || ' ' ||
        coalesce(submitter,'')));
CREATE INDEX idx_submissions_revision_at ON submissions(revision_at DESC)
    WHERE revision_file_key <> '';

-- 社区搜索 trigram 索引（配合 pg_trgm，避免 ILIKE '%kw%' 全表扫描）
CREATE INDEX idx_submissions_title_trgm     ON submissions USING GIN (title gin_trgm_ops);
CREATE INDEX idx_submissions_artist_trgm    ON submissions USING GIN (artist gin_trgm_ops);
CREATE INDEX idx_submissions_album_trgm     ON submissions USING GIN (album gin_trgm_ops);
CREATE INDEX idx_submissions_submitter_trgm ON submissions USING GIN (submitter gin_trgm_ops);

CREATE TRIGGER trg_submissions_updated_at
    BEFORE UPDATE ON submissions
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  音频附件表（支持单个投稿关联多个音频，无 submission_id 唯一约束）
CREATE TABLE submission_audios (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    file_name       VARCHAR(255) NOT NULL,
    cover_url       VARCHAR(500),
    title           VARCHAR(200) NOT NULL DEFAULT '',
    artist          VARCHAR(200) NOT NULL DEFAULT '',
    album           VARCHAR(200) NOT NULL DEFAULT '',
    platform        VARCHAR(50)  NOT NULL DEFAULT '',
    platform_id     VARCHAR(100) NOT NULL DEFAULT '',
    uploaded_by     VARCHAR(100) NOT NULL,
    uploaded_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

--  审核历史表
CREATE TABLE submission_review_history (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    reviewer        VARCHAR(100) NOT NULL,
    reviewer_info   JSONB NOT NULL,
    status          VARCHAR(20)  NOT NULL,
    comment         TEXT NOT NULL DEFAULT '',
    reviewed_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_review_history_submission ON submission_review_history(submission_id, reviewed_at DESC);

CREATE TABLE review_reports (
    id             BIGSERIAL PRIMARY KEY,
    submission_id  BIGINT       NOT NULL CONSTRAINT fk_review_reports_submission
                   REFERENCES submissions(id) ON DELETE CASCADE,
    reviewer       VARCHAR(100) NOT NULL,
    reviewer_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    action         VARCHAR(20)  NOT NULL,
    has_revision   BOOLEAN      NOT NULL DEFAULT FALSE,
    report_md      TEXT         NOT NULL DEFAULT '',
    structured     JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_review_reports_submission ON review_reports(submission_id, created_at DESC);
CREATE INDEX idx_review_reports_reviewer   ON review_reports(reviewer, created_at DESC);

--  歌词文件更新历史表（独立于审核历史）
CREATE TABLE submission_file_history (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    uploader        VARCHAR(100) NOT NULL,
    uploader_info   JSONB NOT NULL,
    file_name       VARCHAR(255) NOT NULL,
    uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_file_history_submission ON submission_file_history(submission_id, uploaded_at DESC);

--  普通评论表
CREATE TABLE submission_comments (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    author          JSONB NOT NULL,
    content         TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_comments_submission ON submission_comments(submission_id, created_at);

--  审核员名单表
CREATE TABLE reviewers (
    username        VARCHAR(100) PRIMARY KEY,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_reviewers_updated_at
    BEFORE UPDATE ON reviewers
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  超级管理员名单（手动维护）：可在前端审核员管理页面对审核员名单进行增删
CREATE TABLE admins (
    username        VARCHAR(100) PRIMARY KEY,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_admins_updated_at
    BEFORE UPDATE ON admins
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  搜索IP显示投稿表（新投稿默认待审核，审核通过后才公开展示）
CREATE TABLE search_ip_submissions (
    id             BIGSERIAL PRIMARY KEY,
    title          VARCHAR(200) NOT NULL DEFAULT '',
    data           JSONB NOT NULL,
    image_keys     JSONB NOT NULL DEFAULT '{}',
    submitter      VARCHAR(100) NOT NULL,
    submitter_info JSONB NOT NULL DEFAULT '{}',
    status         VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_search_ip_submissions_status ON search_ip_submissions(status);

--  每日推荐投稿表
CREATE TABLE daily_recommendations (
    id BIGSERIAL PRIMARY KEY,
    date DATE NOT NULL UNIQUE,
    song_name VARCHAR(200) NOT NULL DEFAULT '',
    artist VARCHAR(200) NOT NULL DEFAULT '',
    cover_key VARCHAR(500) NOT NULL DEFAULT '',
    ncm_id VARCHAR(50) NOT NULL DEFAULT '',
    qq_id VARCHAR(50) NOT NULL DEFAULT '',
    comment TEXT NOT NULL DEFAULT '',
    submitter VARCHAR(100) NOT NULL,
    submitter_info JSONB NOT NULL DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'approved',
    like_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_daily_recommendations_status ON daily_recommendations(status);
CREATE INDEX idx_daily_recommendations_date ON daily_recommendations(date);

--  每日推荐点赞表（UNIQUE 约束保证一人一赞，点赞数以本表统计为准）
CREATE TABLE daily_recommendation_likes (
    id BIGSERIAL PRIMARY KEY,
    recommendation_id BIGINT NOT NULL REFERENCES daily_recommendations(id) ON DELETE CASCADE,
    username VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_daily_rec_like UNIQUE (recommendation_id, username)
);

CREATE INDEX idx_daily_rec_likes_rec ON daily_recommendation_likes(recommendation_id);

--  歌词请愿表（全站公开浏览、登录后可发起/支持/评论；同一平台 ID 的请愿会合并到已有记录）
CREATE TABLE lyric_requests (
    id               BIGSERIAL PRIMARY KEY,
    song_name        VARCHAR(255) NOT NULL,
    artist           VARCHAR(255) NOT NULL,
    album            VARCHAR(255) NOT NULL DEFAULT '',
    -- 平台 ID：找不到或没有时统一存 '0'
    ncm_id           VARCHAR(50)  NOT NULL DEFAULT '0',
    qq_id            VARCHAR(50)  NOT NULL DEFAULT '0',
    spotify_id       VARCHAR(100) NOT NULL DEFAULT '0',
    apple_music_id   VARCHAR(100) NOT NULL DEFAULT '0',
    -- 该歌曲在 Apple Music 上有逐词歌词
    has_apple_ttml   BOOLEAN      NOT NULL DEFAULT FALSE,
    -- 其他备注（可确认的其他信息）
    extra_info       TEXT         NOT NULL DEFAULT '',
    -- 备注（补充说明）
    note             TEXT         NOT NULL DEFAULT '',
    -- pending 待处理 / completed 已完成
    status           VARCHAR(20)  NOT NULL DEFAULT 'pending',
    requester_name   VARCHAR(100) NOT NULL,
    requester_info   JSONB        NOT NULL DEFAULT '{}'::jsonb,
    -- 支持数（发起人默认算一次支持）
    support_count    INT          NOT NULL DEFAULT 0,
    -- 合并的请愿提交次数（同一首歌被重复发起时累加）
    request_count    INT          NOT NULL DEFAULT 1,
    completed_at     TIMESTAMPTZ,
    merged_into_id   BIGINT CONSTRAINT fk_lyric_requests_merged_into
                     REFERENCES lyric_requests(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_requests                IS '歌词请愿';
COMMENT ON COLUMN lyric_requests.status         IS 'pending 待处理 / completed 已完成';
COMMENT ON COLUMN lyric_requests.support_count  IS '支持数，发起人自动算一次';
COMMENT ON COLUMN lyric_requests.request_count  IS '被发起请愿的次数（平台 ID 命中时合并累加）';
COMMENT ON COLUMN lyric_requests.merged_into_id IS '被合并到的目标请愿 ID；非空表示本条已隐藏';

CREATE INDEX idx_lyric_requests_merged_into
    ON lyric_requests(merged_into_id)
    WHERE merged_into_id IS NOT NULL;

-- 平台 ID 去重查询（只索引有效 ID，'0' 不参与）
CREATE INDEX idx_lyric_requests_ncm
    ON lyric_requests(ncm_id) WHERE ncm_id <> '0';
CREATE INDEX idx_lyric_requests_qq
    ON lyric_requests(qq_id) WHERE qq_id <> '0';
CREATE INDEX idx_lyric_requests_spotify
    ON lyric_requests(spotify_id) WHERE spotify_id <> '0';
CREATE INDEX idx_lyric_requests_apple
    ON lyric_requests(apple_music_id) WHERE apple_music_id <> '0';

CREATE INDEX idx_lyric_requests_status      ON lyric_requests(status);
CREATE INDEX idx_lyric_requests_support     ON lyric_requests(support_count DESC, created_at DESC);
CREATE INDEX idx_lyric_requests_created     ON lyric_requests(created_at DESC);
CREATE INDEX idx_lyric_requests_requester   ON lyric_requests(requester_name, created_at DESC);

-- 社区搜索 trigram 索引（配合 pg_trgm，避免 ILIKE '%kw%' 全表扫描）
CREATE INDEX idx_requests_song_trgm      ON lyric_requests USING GIN (song_name gin_trgm_ops);
CREATE INDEX idx_requests_artist_trgm    ON lyric_requests USING GIN (artist gin_trgm_ops);
CREATE INDEX idx_requests_album_trgm     ON lyric_requests USING GIN (album gin_trgm_ops);
CREATE INDEX idx_requests_requester_trgm ON lyric_requests USING GIN (requester_name gin_trgm_ops);

CREATE TRIGGER trg_lyric_requests_updated_at
    BEFORE UPDATE ON lyric_requests
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  请愿支持记录（一人一条，取消即删）
CREATE TABLE lyric_request_supports (
    id         BIGSERIAL PRIMARY KEY,
    request_id BIGINT       NOT NULL REFERENCES lyric_requests(id) ON DELETE CASCADE,
    user_name  VARCHAR(100) NOT NULL,
    user_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE(request_id, user_name)
);

COMMENT ON TABLE lyric_request_supports IS '歌词请愿支持记录';

CREATE INDEX idx_lyric_request_supports_request ON lyric_request_supports(request_id, created_at DESC);
CREATE INDEX idx_lyric_request_supports_user    ON lyric_request_supports(user_name);

--  请愿评论
CREATE TABLE lyric_request_comments (
    id         BIGSERIAL PRIMARY KEY,
    request_id BIGINT       NOT NULL REFERENCES lyric_requests(id) ON DELETE CASCADE,
    user_name  VARCHAR(100) NOT NULL,
    user_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    content    TEXT         NOT NULL,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_request_comments IS '歌词请愿评论';

CREATE INDEX idx_lyric_request_comments_request ON lyric_request_comments(request_id, created_at);

--  投稿与歌词请愿关联（一个投稿可关联多个请愿，不同平台 ID 可能命中不同人发起的请愿）
CREATE TABLE submission_petition_links (
    id                BIGSERIAL PRIMARY KEY,
    submission_id     BIGINT      NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    request_id        BIGINT      NOT NULL REFERENCES lyric_requests(id) ON DELETE CASCADE,
    linked_by         VARCHAR(100) NOT NULL,
    -- 关联邮件 / 完成邮件是否已发送（幂等，避免重试重复发信）
    link_notified     BOOLEAN     NOT NULL DEFAULT FALSE,
    complete_notified BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(submission_id, request_id)
);

COMMENT ON TABLE submission_petition_links IS '投稿与歌词请愿的关联';

CREATE INDEX idx_sp_links_submission ON submission_petition_links(submission_id);
CREATE INDEX idx_sp_links_request    ON submission_petition_links(request_id);

--  最新收录歌曲快照表（每次同步后记录，最多9首）
CREATE TABLE latest_songs (
    id BIGSERIAL PRIMARY KEY,
    sync_history_id BIGINT NOT NULL,
    song_id BIGINT NOT NULL,
    ncm_id VARCHAR(100),
    qq_id VARCHAR(100) NOT NULL DEFAULT '',
    title VARCHAR(500) NOT NULL DEFAULT '',
    artist VARCHAR(500) NOT NULL DEFAULT '',
    cover_url VARCHAR(1000) NOT NULL DEFAULT '',
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_latest_songs_sync ON latest_songs(sync_history_id);

--  消息中心 / 通知表
--  注意：项目没有 users 表，用户身份来自 Casdoor JWT（claims.name），
--  因此 username 不建外键，与 submissions.submitter / reviewers.username 同域。
CREATE TABLE notifications (
    id            BIGSERIAL PRIMARY KEY,
    username      VARCHAR(100)  NOT NULL,
    type          VARCHAR(20)   NOT NULL DEFAULT 'system',
    title         VARCHAR(200)  NOT NULL DEFAULT '',
    content       TEXT          NOT NULL DEFAULT '',
    is_read       BOOLEAN       NOT NULL DEFAULT FALSE,
    action_path   VARCHAR(500),
    action_label  VARCHAR(100),
    created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    read_at       TIMESTAMPTZ,
    result        VARCHAR(20)   NOT NULL DEFAULT ''
);

COMMENT ON TABLE  notifications IS '站内消息/通知中心';
COMMENT ON COLUMN notifications.username IS '接收者用户名，对应 JWT claims.name';
COMMENT ON COLUMN notifications.type IS 'system / review / submission / comment';
COMMENT ON COLUMN notifications.action_path IS '前端跳转路径，如 /review/detail?id=123';
COMMENT ON COLUMN notifications.action_label IS '跳转按钮文案，如 查看投稿';
COMMENT ON COLUMN notifications.result IS
    '审核结果细分：approved / rejected / need_revision / missing_audio / closed（仅 type=review 有值）';

--  主查询：某人消息按时间倒序分页
CREATE INDEX idx_notifications_user_created ON notifications (username, created_at DESC);
--  按类型筛选（/messages 页 Tabs）
CREATE INDEX idx_notifications_user_type ON notifications (username, type, created_at DESC);
--  未读计数：部分索引，只索引未读行，体积小
CREATE INDEX idx_notifications_user_unread ON notifications (username) WHERE is_read = FALSE;
--  运维清理
CREATE INDEX idx_notifications_created ON notifications (created_at DESC);

ALTER TABLE notifications
    ADD CONSTRAINT ck_notifications_type
    CHECK (type IN ('system', 'review', 'submission', 'comment'));

--  系统公告：每次发布留一条记录，同时保存邮件发送结果
--  收件人范围与站内信一致（投稿者 ∪ 审核员），不给 users 建外键：项目没有 users 表
CREATE TABLE announcements (
    id               BIGSERIAL    PRIMARY KEY,
    title            VARCHAR(200) NOT NULL,
    content          TEXT         NOT NULL,
    action_path      VARCHAR(500) NOT NULL DEFAULT '',
    action_label     VARCHAR(100) NOT NULL DEFAULT '',
    sender           VARCHAR(100) NOT NULL,
    mail_enabled     BOOLEAN      NOT NULL DEFAULT FALSE,
    audience_count   INTEGER      NOT NULL DEFAULT 0,
    mail_sent        INTEGER      NOT NULL DEFAULT 0,
    mail_failed      INTEGER      NOT NULL DEFAULT 0,
    mail_skipped     INTEGER      NOT NULL DEFAULT 0,
    mail_status      VARCHAR(20)  NOT NULL DEFAULT 'none',
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    mail_finished_at TIMESTAMPTZ
);

COMMENT ON TABLE  announcements                 IS '系统公告发布记录（站内信 + 可选邮件）';
COMMENT ON COLUMN announcements.sender          IS '发布人用户名，对应 JWT claims.name';
COMMENT ON COLUMN announcements.action_path     IS '站内信跳转路径，空串表示不跳转';
COMMENT ON COLUMN announcements.mail_enabled    IS '本次发布是否勾选了发送邮件';
COMMENT ON COLUMN announcements.audience_count  IS '站内信入队时的收件人总数';
COMMENT ON COLUMN announcements.mail_status     IS 'none 未发邮件 / sending 发送中 / done 已完成';
COMMENT ON COLUMN announcements.mail_sent       IS '邮件发送成功数';
COMMENT ON COLUMN announcements.mail_failed     IS '邮件发送失败数';
COMMENT ON COLUMN announcements.mail_skipped    IS '跳过数：Casdoor 查不到邮箱的用户';

--  历史列表按时间倒序
CREATE INDEX idx_announcements_created ON announcements (created_at DESC);

ALTER TABLE announcements
    ADD CONSTRAINT ck_announcements_mail_status
    CHECK (mail_status IN ('none', 'sending', 'done'));

--  用户公开主页扩展资料表
--  项目没有 users 表，username 对应 Casdoor name / JWT claims.name，不建外键；
--  只存 Casdoor 里没有的展示字段（签名 / 背景图 / 生日 / 性别）。
CREATE TABLE user_profiles (
    username   VARCHAR(100) PRIMARY KEY,
    bio        VARCHAR(200) NOT NULL DEFAULT '',
    banner_key VARCHAR(500) NOT NULL DEFAULT '',
    birthday   DATE,
    gender     VARCHAR(16)  NOT NULL DEFAULT 'unknown',
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  user_profiles            IS '用户公开主页扩展资料（Casdoor 之外的本地字段）';
COMMENT ON COLUMN user_profiles.username   IS 'Casdoor username / JWT claims.name';
COMMENT ON COLUMN user_profiles.banner_key IS 'MinIO 对象 key，前缀 profile-banner/；空串表示未设置';
COMMENT ON COLUMN user_profiles.birthday   IS '生日，DATE 无时区；NULL 表示未填写';
COMMENT ON COLUMN user_profiles.gender     IS 'male / female / other / unknown';

-- gender 用 varchar + CHECK，不用 PG enum：后续加值只需改约束，回滚也更简单
ALTER TABLE user_profiles
    ADD CONSTRAINT ck_user_profiles_gender
    CHECK (gender IN ('male', 'female', 'other', 'unknown'));

CREATE TRIGGER trg_user_profiles_updated_at
    BEFORE UPDATE ON user_profiles
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  GitHub 绑定表：一个站点用户（JWT claims.name）最多绑定一个 GitHub 账号
CREATE TABLE user_github_bindings (
    id            BIGSERIAL PRIMARY KEY,
    username      VARCHAR(100) NOT NULL,
    github_id     BIGINT       NOT NULL,
    github_login  VARCHAR(100) NOT NULL,
    github_email  VARCHAR(255),
    github_avatar VARCHAR(500),
    bound_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 一个站点用户只能绑定一个 GitHub
CREATE UNIQUE INDEX uq_user_github_bindings_username ON user_github_bindings(username);
-- 一个 GitHub 账号只能绑定一个站点用户
CREATE UNIQUE INDEX uq_user_github_bindings_github_id ON user_github_bindings(github_id);

CREATE TRIGGER trg_user_github_bindings_updated_at
    BEFORE UPDATE ON user_github_bindings
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  已迁移 PR 记录表：全局去重核心，任何用户迁移时命中 pr_number 即跳过
CREATE TABLE github_migrated_prs (
    id            BIGSERIAL PRIMARY KEY,
    pr_number     INT          NOT NULL,
    username      VARCHAR(100) NOT NULL,
    submission_id BIGINT,
    -- 迁移写入时记录 PR 状态，关闭阶段据此过滤，不必再逐条 get_pr
    state         VARCHAR(20)  NOT NULL DEFAULT 'open',
    migrated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 全局唯一：同一 PR 只迁移一次
CREATE UNIQUE INDEX uq_github_migrated_prs_number ON github_migrated_prs(pr_number);
CREATE INDEX idx_github_migrated_prs_username ON github_migrated_prs(username);
CREATE INDEX idx_github_migrated_prs_state ON github_migrated_prs(state);

COMMENT ON COLUMN github_migrated_prs.state IS 'PR 状态 open/closed：迁移写入时记录，关闭阶段据此过滤';

--  迁移任务与进度表
CREATE TABLE github_migration_tasks (
    id              BIGSERIAL PRIMARY KEY,
    username        VARCHAR(100) NOT NULL,
    github_login    VARCHAR(100) NOT NULL,
    status          VARCHAR(20)  NOT NULL DEFAULT 'pending',
    total_prs       INT          NOT NULL DEFAULT 0,
    processed_prs   INT          NOT NULL DEFAULT 0,
    created_count   INT          NOT NULL DEFAULT 0,
    skipped_count   INT          NOT NULL DEFAULT 0,
    failed_count    INT          NOT NULL DEFAULT 0,
    cursor          VARCHAR(64),
    error           TEXT,
    close_pr_status VARCHAR(20)  NOT NULL DEFAULT 'pending',
    closed_pr_count INT          NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ
);

COMMENT ON COLUMN github_migration_tasks.status IS 'pending/running/completed/failed';
COMMENT ON COLUMN github_migration_tasks.close_pr_status IS 'pending/running/completed/failed';
COMMENT ON COLUMN github_migration_tasks.cursor IS '断点游标（GraphQL endCursor），重试时从此继续';

CREATE INDEX idx_github_migration_tasks_user ON github_migration_tasks(username, created_at DESC);
CREATE INDEX idx_github_migration_tasks_status ON github_migration_tasks(status);

-- 把「同一用户只能有一个进行中任务」落到数据库，Go 侧捕获 23505
-- 返回 ErrMigrationInProgress，比先 SELECT 再 INSERT 的乐观判断可靠。
CREATE UNIQUE INDEX uq_migration_active_per_user
    ON github_migration_tasks(username)
    WHERE status IN ('pending', 'running');

COMMENT ON INDEX uq_migration_active_per_user
    IS '同一用户同时只允许一个 pending/running 迁移任务';

CREATE TRIGGER trg_github_migration_tasks_updated_at
    BEFORE UPDATE ON github_migration_tasks
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件主表
CREATE TABLE plugins (
    id              BIGSERIAL PRIMARY KEY,
    plugin_key      VARCHAR(100) NOT NULL UNIQUE,
    name            VARCHAR(128) NOT NULL,
    summary         VARCHAR(512) NOT NULL DEFAULT '',
    description_md  TEXT NOT NULL DEFAULT '',
    author          VARCHAR(256) NOT NULL DEFAULT '',
    homepage        VARCHAR(500) NOT NULL DEFAULT '',
    repo_url        VARCHAR(500) NOT NULL DEFAULT '',
    license         VARCHAR(128) NOT NULL DEFAULT '',
    tags            JSONB NOT NULL DEFAULT '[]'::jsonb,
    icon_key        VARCHAR(500) NOT NULL DEFAULT '',
    owner_username  VARCHAR(100) NOT NULL DEFAULT '',
    status          VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugins_status ON plugins(status);
CREATE INDEX idx_plugins_owner ON plugins(owner_username);

CREATE TRIGGER trg_plugins_updated_at
    BEFORE UPDATE ON plugins
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件版本表
--  同一插件允许重复版本号与重复插件包：更新插件时始终追加新的历史记录，
--  因此 (plugin_id, version) 与 sha256 均不建唯一约束。
CREATE TABLE plugin_versions (
    id              BIGSERIAL PRIMARY KEY,
    -- 版本是插件的从属数据，删插件时级联删除，避免「有版本就永远删不掉」
    plugin_id       BIGINT NOT NULL CONSTRAINT fk_plugin_versions_plugin
                    REFERENCES plugins(id) ON DELETE CASCADE,
    version         VARCHAR(64) NOT NULL,
    channel         VARCHAR(20) NOT NULL,
    api_version     INT NOT NULL DEFAULT 0,
    min_app_version VARCHAR(64) NOT NULL DEFAULT '',
    platforms       JSONB NOT NULL DEFAULT '[]'::jsonb,
    entry           VARCHAR(512) NOT NULL,
    artifact_key    VARCHAR(500) NOT NULL,
    sha256          CHAR(64) NOT NULL,
    size_bytes      BIGINT NOT NULL,
    manifest        JSONB NOT NULL DEFAULT '{}'::jsonb,
    readme_md       TEXT NOT NULL DEFAULT '',
    changelog_md    TEXT NOT NULL DEFAULT '',
    review_status   VARCHAR(20) NOT NULL DEFAULT 'pending',
    listing_status  VARCHAR(20) NOT NULL DEFAULT 'unlisted',
    submitted_by    VARCHAR(100) NOT NULL,
    submitter_info  JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewer        VARCHAR(100) NOT NULL DEFAULT '',
    reviewer_info   JSONB NOT NULL DEFAULT '{}'::jsonb,
    review_comment  TEXT NOT NULL DEFAULT '',
    download_count  BIGINT NOT NULL DEFAULT 0,
    submitted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at     TIMESTAMPTZ,
    listed_at       TIMESTAMPTZ,
    yanked_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON CONSTRAINT fk_plugin_versions_plugin ON plugin_versions
    IS '版本随插件删除';

CREATE INDEX idx_plugin_versions_sha ON plugin_versions(sha256);
CREATE INDEX idx_plugin_versions_plugin ON plugin_versions(plugin_id, version);
CREATE INDEX idx_plugin_versions_catalog ON plugin_versions(review_status, listing_status);
CREATE INDEX idx_plugin_versions_pending ON plugin_versions(review_status, submitted_at);

CREATE TRIGGER trg_plugin_versions_updated_at
    BEFORE UPDATE ON plugin_versions
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件审核历史
CREATE TABLE plugin_review_history (
    id            BIGSERIAL PRIMARY KEY,
    version_id    BIGINT NOT NULL REFERENCES plugin_versions(id) ON DELETE CASCADE,
    reviewer      VARCHAR(100) NOT NULL,
    reviewer_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    action        VARCHAR(20) NOT NULL,
    comment       TEXT NOT NULL DEFAULT '',
    reviewed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugin_review_history_version
    ON plugin_review_history(version_id, reviewed_at DESC);

--  插件管理操作审计
CREATE TABLE plugin_audit_logs (
    id            BIGSERIAL PRIMARY KEY,
    operator      VARCHAR(100) NOT NULL,
    operator_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    action        VARCHAR(50) NOT NULL,
    target_type   VARCHAR(20) NOT NULL,
    target_id     BIGINT NOT NULL,
    reason        TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugin_audit_target
    ON plugin_audit_logs(target_type, target_id, created_at DESC);

--  插件评论表（对齐 submission_comments 的结构）
CREATE TABLE plugin_comments (
    id          BIGSERIAL PRIMARY KEY,
    plugin_key  VARCHAR(100) NOT NULL REFERENCES plugins(plugin_key) ON DELETE CASCADE,
    author      JSONB NOT NULL DEFAULT '{}'::jsonb,
    content     TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugin_comments_plugin ON plugin_comments(plugin_key, created_at);

--  插件评分表：每个用户对每个插件只保留一条评分，重复评价视为修改
CREATE TABLE plugin_ratings (
    id          BIGSERIAL PRIMARY KEY,
    plugin_key  VARCHAR(100) NOT NULL REFERENCES plugins(plugin_key) ON DELETE CASCADE,
    username    VARCHAR(100) NOT NULL,
    score       SMALLINT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_plugin_ratings_score CHECK (score BETWEEN 1 AND 5),
    UNIQUE (plugin_key, username)
);

CREATE INDEX idx_plugin_ratings_plugin ON plugin_ratings(plugin_key);

CREATE TRIGGER trg_plugin_ratings_updated_at
    BEFORE UPDATE ON plugin_ratings
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件登录授权记录表
--  AMLL TTML Tool 等外部插件通过设备码授权后签发的长期令牌（只存 SHA-256 摘要）。
--  用户在「个人中心 → 账号安全」中撤销后立即失效。
CREATE TABLE plugin_authorizations (
    id             BIGSERIAL PRIMARY KEY,
    user_id        VARCHAR(100) NOT NULL,
    username       VARCHAR(100) NOT NULL,
    display_name   VARCHAR(200) NOT NULL DEFAULT '',
    avatar         VARCHAR(500) NOT NULL DEFAULT '',
    plugin_id      VARCHAR(100) NOT NULL,
    plugin_name    VARCHAR(100) NOT NULL,
    plugin_version VARCHAR(32)  NOT NULL DEFAULT '',
    scopes         VARCHAR(255) NOT NULL DEFAULT '',
    token_hash     VARCHAR(64)  NOT NULL,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_used_at   TIMESTAMPTZ,
    revoked_at     TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_plugin_authorizations_token_hash
    ON plugin_authorizations(token_hash);
CREATE INDEX idx_plugin_authorizations_user_active
    ON plugin_authorizations(user_id)
    WHERE revoked_at IS NULL;

COMMENT ON TABLE plugin_authorizations IS '外部插件（如 AMLL TTML Tool）设备码授权记录';
COMMENT ON COLUMN plugin_authorizations.scopes IS '逗号分隔的授权权限 ID，如 profile:read,lyrics:search,lyrics:submit';
COMMENT ON COLUMN plugin_authorizations.token_hash IS '插件令牌的 SHA-256 十六进制摘要，不保存明文令牌';
COMMENT ON COLUMN plugin_authorizations.revoked_at IS '撤销时间；非空后该令牌立即失效';

CREATE TABLE documents (
    id              BIGSERIAL PRIMARY KEY,
    -- slug 唯一性由下面的部分唯一索引表达；软删掉的行不再占用 slug
    slug            VARCHAR(100) NOT NULL,
    title           VARCHAR(200) NOT NULL,
    group_name      VARCHAR(20)  NOT NULL DEFAULT 'lyrics',
    status          VARCHAR(20)  NOT NULL DEFAULT 'draft',
    sort_order      INT          NOT NULL DEFAULT 0,
    content         TEXT         NOT NULL DEFAULT '',
    created_by      VARCHAR(100) NOT NULL DEFAULT '',
    updated_by      VARCHAR(100) NOT NULL DEFAULT '',
    created_by_info JSONB        NOT NULL DEFAULT '{}'::jsonb,
    updated_by_info JSONB        NOT NULL DEFAULT '{}'::jsonb,
    published_at    TIMESTAMPTZ,
    -- 软删除 + 操作人，所有读路径统一带 deleted_at IS NULL
    deleted_at      TIMESTAMPTZ,
    deleted_by      VARCHAR(100) NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 只对未删除行约束 slug 与列表查询
CREATE UNIQUE INDEX ux_documents_slug_active
    ON documents(slug)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_documents_active_group_status
    ON documents(group_name, status, sort_order, id)
    WHERE deleted_at IS NULL;

COMMENT ON COLUMN documents.deleted_at IS '软删除时间；非空表示已从列表与站点移除，历史版本仍保留';
COMMENT ON COLUMN documents.deleted_by IS '删除操作人的 Casdoor 用户名（系统无数值用户主键）';

CREATE TRIGGER trg_documents_updated_at
    BEFORE UPDATE ON documents
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE documents IS 'Markdown 文档';
COMMENT ON COLUMN documents.group_name IS '分组：lyrics（歌词库）/ api（AMLL Hub API）';
COMMENT ON COLUMN documents.status IS '状态：draft/published';

-- 版本快照：只保存标题与正文，组织字段不回滚
CREATE TABLE document_revisions (
    id          BIGSERIAL PRIMARY KEY,
    document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    title       VARCHAR(200) NOT NULL,
    content     TEXT NOT NULL,
    note        VARCHAR(300) NOT NULL DEFAULT '',
    author      VARCHAR(100) NOT NULL DEFAULT '',
    author_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_document_revisions_doc ON document_revisions(document_id, id DESC);

COMMENT ON TABLE document_revisions IS '文档版本快照';
CREATE TABLE song_groups (
    song_id     BIGINT PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    group_id    BIGINT      NOT NULL,
    is_head     BOOLEAN     NOT NULL DEFAULT FALSE,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_song_groups_group ON song_groups(group_id);
-- 部分索引：查「每组代表版本」时只扫 head 行
CREATE INDEX idx_song_groups_head ON song_groups(group_id) WHERE is_head;

COMMENT ON TABLE  song_groups             IS '歌曲文件的分组合并结果，由 Worker 同步后全量重算';
COMMENT ON COLUMN song_groups.group_id    IS '组内最小 song_id，作为规范组 ID，稳定不变';
COMMENT ON COLUMN song_groups.is_head     IS '是否为组内代表版本（commit_timestamp 最大）';
COMMENT ON COLUMN song_groups.computed_at IS '该行最近一次被分组重算写入的时间';

-- ============================================================================
-- 以下为原 002~016 迁移合并内容
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 审核员招募（原 002_reviewer_recruitment）
-- ----------------------------------------------------------------------------
-- 招募表保存完整表单快照和到日的起止时间。
CREATE TABLE reviewer_recruitments (
    id UUID PRIMARY KEY,
    form_data JSONB NOT NULL,
    starts_on DATE NOT NULL,
    ends_on DATE,
    ended_on DATE,
    target_members INT NOT NULL DEFAULT 0 CHECK (target_members >= 0),
    completed_count INT NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_by VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_reviewer_recruitments_active ON reviewer_recruitments ((status)) WHERE status = 'active';

CREATE TABLE reviewer_recruitment_members (
    id BIGSERIAL PRIMARY KEY,
    recruitment_id UUID NOT NULL REFERENCES reviewer_recruitments(id) ON DELETE CASCADE,
    username VARCHAR(100) NOT NULL,
    user_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- 每篇的文件版本、接受者集合、累计修改意见、加试与通过标记均随报名删除。
    progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(recruitment_id, username)
);
CREATE INDEX idx_reviewer_recruitment_members_username ON reviewer_recruitment_members(username);

-- ----------------------------------------------------------------------------
-- 投稿歌词文件版本（原 003_submission_file_versions）
-- ----------------------------------------------------------------------------
-- 投稿歌词文件版本表：每次用户上传/编辑器保存/审核员修订都新增一条记录，
-- 历史文件永久保留，审核通过/不通过/关闭不再移动或删除对象存储文件。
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
CREATE INDEX idx_file_versions_file_name ON submission_file_versions(file_name);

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

COMMENT ON COLUMN submissions.current_file_version_id IS
    '当前选中的歌词文件版本（submission_file_versions.id）；为空时回退到 file_name 指向的待审核对象';

-- 公开主页 GitHub 歌词需要按文件名批量判断是否已存在站内投稿/文件版本记录（原 008_github_lyrics_filter_index）
CREATE INDEX idx_submissions_file_name ON submissions (file_name);

-- 审核看板按时间窗口聚合审核历史（原 007_review_history_index）
CREATE INDEX idx_review_history_reviewed
    ON submission_review_history (reviewed_at DESC, reviewer);

-- ----------------------------------------------------------------------------
-- 歌词制作占位（原 004_lyric_placeholders）
-- ----------------------------------------------------------------------------
-- 歌词制作占位：创建者发布一组待制作歌词的歌曲（仅需歌名 + 歌手，可自定义标题），
-- 其他用户投稿歌词时可绑定其中条目；审核通过后自动标记条目完成，
-- 全部条目都有通过审核的投稿后占位自动关闭。
CREATE TABLE lyric_placeholders (
    id           BIGSERIAL PRIMARY KEY,
    -- 自定义标题；创建时留空会自动使用第一首歌名
    title        VARCHAR(255) NOT NULL,
    note         TEXT         NOT NULL DEFAULT '',
    -- open 进行中 / closed 已关闭
    status       VARCHAR(20)  NOT NULL DEFAULT 'open',
    -- '' 未关闭 / auto 全部完成自动关闭 / manual 创建者手动关闭
    close_reason VARCHAR(20)  NOT NULL DEFAULT '',
    owner_name   VARCHAR(100) NOT NULL,
    owner_info   JSONB        NOT NULL DEFAULT '{}'::jsonb,
    -- 条目总数 / 已有通过投稿的条目数（冗余计数，关联或审核变化时重算）
    item_count   INT          NOT NULL DEFAULT 0,
    done_count   INT          NOT NULL DEFAULT 0,
    closed_at    TIMESTAMPTZ,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_placeholders              IS '歌词制作占位';
COMMENT ON COLUMN lyric_placeholders.title        IS '自定义标题，留空时由首条歌曲名生成';
COMMENT ON COLUMN lyric_placeholders.status       IS 'open 进行中 / closed 已关闭';
COMMENT ON COLUMN lyric_placeholders.close_reason IS 'auto 全部条目完成自动关闭 / manual 创建者手动关闭';
COMMENT ON COLUMN lyric_placeholders.item_count   IS '条目总数';
COMMENT ON COLUMN lyric_placeholders.done_count   IS '已有通过审核投稿的条目数';

CREATE INDEX idx_lyric_placeholders_status  ON lyric_placeholders(status, created_at DESC);
CREATE INDEX idx_lyric_placeholders_created ON lyric_placeholders(created_at DESC);
CREATE INDEX idx_lyric_placeholders_owner   ON lyric_placeholders(owner_name, created_at DESC);

CREATE TRIGGER trg_lyric_placeholders_updated_at
    BEFORE UPDATE ON lyric_placeholders
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

-- 占位条目（一条占位可包含多首歌曲）
CREATE TABLE lyric_placeholder_items (
    id             BIGSERIAL PRIMARY KEY,
    placeholder_id BIGINT       NOT NULL REFERENCES lyric_placeholders(id) ON DELETE CASCADE,
    song_name      VARCHAR(255) NOT NULL,
    artist         VARCHAR(255) NOT NULL,
    -- 展示顺序，从 0 开始
    position       INT          NOT NULL DEFAULT 0,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_placeholder_items IS '歌词制作占位条目';

CREATE INDEX idx_lyric_placeholder_items_placeholder ON lyric_placeholder_items(placeholder_id, position);
CREATE INDEX idx_lyric_placeholder_items_song_name   ON lyric_placeholder_items(song_name);

-- 投稿与占位条目关联（一个投稿可绑定多个条目；同一条目可被多条投稿绑定）
CREATE TABLE submission_placeholder_links (
    id                  BIGSERIAL PRIMARY KEY,
    submission_id       BIGINT       NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    placeholder_item_id BIGINT       NOT NULL REFERENCES lyric_placeholder_items(id) ON DELETE CASCADE,
    -- 冗余的占位 ID：审核状态变化时按占位聚合重算，避免每次多一层 join
    placeholder_id      BIGINT       NOT NULL REFERENCES lyric_placeholders(id) ON DELETE CASCADE,
    linked_by           VARCHAR(100) NOT NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE(submission_id, placeholder_item_id)
);

COMMENT ON TABLE submission_placeholder_links IS '投稿与歌词制作占位条目的关联';

CREATE INDEX idx_sp_ph_links_submission  ON submission_placeholder_links(submission_id);
CREATE INDEX idx_sp_ph_links_placeholder ON submission_placeholder_links(placeholder_id, placeholder_item_id);

-- 歌词制作占位评论
CREATE TABLE lyric_placeholder_comments (
    id             BIGSERIAL PRIMARY KEY,
    placeholder_id BIGINT       NOT NULL REFERENCES lyric_placeholders(id) ON DELETE CASCADE,
    user_name      VARCHAR(100) NOT NULL,
    user_info      JSONB        NOT NULL DEFAULT '{}'::jsonb,
    content        TEXT         NOT NULL,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_placeholder_comments IS '歌词制作占位评论';

CREATE INDEX idx_lyric_placeholder_comments_placeholder
    ON lyric_placeholder_comments(placeholder_id, created_at);

-- 歌词请愿 / 占位的操作事件（用于时间线补齐无法从业务数据推导的操作，例如编辑）
CREATE TABLE lyric_activity_events (
    id          BIGSERIAL PRIMARY KEY,
    -- request 歌词请愿 / placeholder 歌词制作占位
    target_type VARCHAR(20)  NOT NULL,
    target_id   BIGINT       NOT NULL,
    -- edited 编辑等显式操作；created 等仍由业务数据合成
    event_type  VARCHAR(30)  NOT NULL,
    actor_name  VARCHAR(100) NOT NULL,
    actor_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_activity_events IS '歌词请愿 / 占位时间线操作事件';

CREATE INDEX idx_lyric_activity_target
    ON lyric_activity_events(target_type, target_id, created_at);

-- 社区搜索 trigram 索引（pg_trgm 扩展已在文件开头创建）
CREATE INDEX idx_placeholders_title_trgm       ON lyric_placeholders USING GIN (title gin_trgm_ops);
CREATE INDEX idx_placeholders_note_trgm        ON lyric_placeholders USING GIN (note gin_trgm_ops);
CREATE INDEX idx_placeholder_items_song_trgm   ON lyric_placeholder_items USING GIN (song_name gin_trgm_ops);
CREATE INDEX idx_placeholder_items_artist_trgm ON lyric_placeholder_items USING GIN (artist gin_trgm_ops);

-- ----------------------------------------------------------------------------
-- 用户个性化配置（原 005_user_preferences）
-- ----------------------------------------------------------------------------
-- 只存本站自有配置，用户身份主键沿用 Casdoor 的 username（不做外键）。
CREATE TABLE user_preferences (
    username   VARCHAR(100) PRIMARY KEY,
    data       JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  user_preferences       IS '用户个性化配置（AMLL 样式 / 编辑器背景）';
COMMENT ON COLUMN user_preferences.data  IS '偏好 JSON：{ amll: {...}, editor: {...} }';

CREATE TRIGGER trg_user_preferences_updated_at
    BEFORE UPDATE ON user_preferences
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

-- ----------------------------------------------------------------------------
-- AMLL TTML API 兼容（原 006_amll_api）
-- ----------------------------------------------------------------------------
-- 歌词 ID 由文件名经 FNV-1a 64 位哈希后截断到 53 位（JavaScript 安全整数范围）。
-- 算法与上游 amll-dev/amll-ttml-api 的 LyricId::from_filename 完全一致。
CREATE OR REPLACE FUNCTION amll_lyric_id(file_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
    hash_value NUMERIC := 14695981039346656037; -- FNV-1a offset basis: 0xcbf29ce484222325
    fnv_prime  NUMERIC := 1099511628211; -- FNV prime: 0x100000001b3
    hash_mod   NUMERIC := 18446744073709551616; -- 2^64
    id_mod     NUMERIC := 9007199254740992; -- 2^53
    raw_bytes  BYTEA;
    i          INT;
    b          INT;
    low        INT;
BEGIN
    IF file_name IS NULL THEN
        RETURN NULL;
    END IF;
    raw_bytes := convert_to(file_name, 'UTF8');
    IF octet_length(raw_bytes) = 0 THEN
        RETURN mod(hash_value, id_mod)::BIGINT;
    END IF;
    FOR i IN 0 .. octet_length(raw_bytes) - 1 LOOP
        b := get_byte(raw_bytes, i);
        low := (mod(hash_value, 256)::INT # b)::INT;
        hash_value := mod((hash_value - mod(hash_value, 256) + low) * fnv_prime, hash_mod);
    END LOOP;
    RETURN mod(hash_value, id_mod)::BIGINT;
END;
$$;

COMMENT ON FUNCTION amll_lyric_id(TEXT)
    IS 'AMLL TTML API 兼容的 53 位歌词 ID：文件名 FNV-1a 64 位哈希后截断';

CREATE INDEX idx_songs_lyric_id ON songs (amll_lyric_id(raw_lyric_file));

-- ----------------------------------------------------------------------------
-- 词库接口调用统计（原 013_api_call_stats + 014_api_call_not_found）
-- ----------------------------------------------------------------------------
-- 词库相关接口调用按天聚合（长期保留）
CREATE TABLE api_call_daily_stats (
    day                DATE NOT NULL,
    endpoint           VARCHAR(120) NOT NULL,
    method             VARCHAR(10) NOT NULL,
    total_count        BIGINT NOT NULL DEFAULT 0,
    success_count      BIGINT NOT NULL DEFAULT 0,
    client_error_count BIGINT NOT NULL DEFAULT 0,
    server_error_count BIGINT NOT NULL DEFAULT 0,
    total_duration_ms  BIGINT NOT NULL DEFAULT 0,
    not_found_count    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, endpoint, method)
);

CREATE INDEX idx_api_call_daily_stats_day ON api_call_daily_stats (day);

-- ----------------------------------------------------------------------------
-- 歌词播放量统计（原 015_lyric_play_stats）
-- ----------------------------------------------------------------------------
-- 按天聚合 + 总播放量：计数从功能上线后开始累积，不回溯历史；
-- 每日表永久保留用于日/周/月榜聚合，totals 表用于总榜与单曲播放量快速查询。
CREATE TABLE lyric_play_daily (
    group_id   BIGINT NOT NULL,
    day        DATE   NOT NULL,
    play_count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, day)
);

CREATE INDEX idx_lyric_play_daily_day
    ON lyric_play_daily (day, play_count DESC);

COMMENT ON TABLE  lyric_play_daily            IS '歌词播放量按天聚合（按歌曲分组 group_id 统计，永久保留）';
COMMENT ON COLUMN lyric_play_daily.group_id   IS '歌曲分组 ID（song_groups.group_id，组内最小 song_id；无分组时退化为 song_id）';
COMMENT ON COLUMN lyric_play_daily.play_count IS '当日有效播放次数（同一用户/设备每天每首最多计 3 次）';

CREATE TABLE lyric_play_totals (
    group_id   BIGINT PRIMARY KEY,
    play_count BIGINT      NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_play_totals            IS '歌词总播放量（所有天累计，用于总榜与单曲播放量展示）';
COMMENT ON COLUMN lyric_play_totals.play_count IS '累计有效播放次数';

-- ============================================================================
-- 内置 API 文档（原 010_api_docs_public_cors / 011_api_docs / 012_api_docs_toc / 016_api_docs_lyric_plays）
-- ============================================================================
-- 内置 API 文档（合并自原 010/011/012/016 迁移）
INSERT INTO documents (
  slug, title, group_name, status, sort_order, content,
  created_by, updated_by, created_by_info, updated_by_info, published_at
)
VALUES
('api-overview',
  'API 概览',
  'api',
  'published',
  10,
  $api_doc_0$AMLL Hub 对外提供两套 HTTP API：面向歌词客户端与插件的 **AMLL TTML 兼容接口（`/v1/*`）**，以及支撑本站完整功能的 **AMLL Hub 业务接口（`/api/v1/*`）**。兼容接口的路径与官方 AMLL TTML API 保持一致，客户端只需替换 Base URL 即可接入；业务接口覆盖搜索、歌词文件、投稿社区、歌词请愿、插件商店、文档与用户等能力。

## 基础信息

| 项目 | 值 |
| --- | --- |
| 生产环境 Base URL | `https://api.amllhub.bikonoo.com/` |
| 协议 | HTTPS，JSON 响应为 UTF-8（`application/json`） |
| 歌词文件 | `text/plain` / `application/ttml+xml` 等纯文本或二进制流 |
| 跨域 | `/v1/*` 与文档中标注「公开」的只读 `/api/v1/*` 接口允许任意来源跨域（`Access-Control-Allow-Origin: *`）；其余 `/api/v1/*`（认证、写接口、管理接口）由服务端 `CORS_ALLOWED_ORIGINS` 配置允许来源 |
| 鉴权 | 公开接口无需鉴权；受保护接口使用 `Authorization: Bearer <token>` |

> 自部署时 Base URL 以实际部署的域名（前端 `VITE_API_BASE` 指向的地址）为准。文档页内的「在线调试」会自动使用当前站点的 API 地址。

## 接口总览

| 模块 | 方法与路径 | 鉴权 | 说明 | 文档 |
| --- | --- | --- | --- | --- |
| 原生 | `GET /v1/lyrics/search` | 否 | 按曲名、歌手、专辑、歌词正文、贡献者搜索歌词 | [原生接口](/docs/api-native#搜索歌词) |
| 原生 | `GET /v1/lyrics/get` | 否 | 按 ID、文件名或平台 ID 获取完整 TTML 歌词 | [原生接口](/docs/api-native#获取歌词) |
| LrcLib | `GET /v1/lrclib/search` | 否 | 兼容 LrcLib 协议的歌词搜索（裸数组响应） | [LrcLib 接口](/docs/api-lrclib#搜索歌词) |
| LrcLib | `GET /v1/lrclib/get` | 否 | 兼容 LrcLib 协议的模糊匹配 | [LrcLib 接口](/docs/api-lrclib#模糊匹配) |
| LrcLib | `GET /v1/lrclib/get/{id}` | 否 | 兼容 LrcLib 协议的按 ID 获取 | [LrcLib 接口](/docs/api-lrclib#根据-id-获取歌词) |
| 站内接口 | `/api/v1/*` | 视接口而定 | 搜索、曲库、歌词文件、无歌词记录、同步与运行状态 | [曲库与歌词](/docs/api-hub-library) |
| 歌词播放 | `GET /api/v1/lyric-plays/*` | 否 | 歌词播放量与播放排行榜 | [歌词播放量](/docs/api-lyric-plays) |
| 站内接口 | `/api/v1/*` | 视接口而定 | 投稿、社区、歌词请愿、歌词制作占位、每日推荐 | [投稿与社区](/docs/api-hub-community) |
| 站内接口 | `/api/v1/*` | 视接口而定 | 插件商店、用户资料 | [插件与用户](/docs/api-hub-store-users) |
| 站内接口 | `/api/v1/*` | 视接口而定 | 文档、认证、审核与管理 | [文档与认证](/docs/api-hub-docs-auth) |
| 运行状态 | `GET /health`、`GET /api/v1/sync/status` | 否 | 健康检查与词库同步状态 | [同步与运行状态](/docs/api-hub-library#同步与运行状态) |

> **兼容范围**：`/v1/*` 当前实现了上表中的 5 个端点，不包含官方 API 的 `/v1/lyrics/list`、`/v1/status`、`/v1/webhook/sync` 以及游标分页；需要状态、同步或遍历能力请使用 `/api/v1/*` 下的对应接口。

## 鉴权

公开接口（歌词搜索、歌词获取、业务接口中的浏览类接口）无需任何凭证。

需要登录的接口（投稿、评论、点赞、文档管理等）在请求头携带登录接口返回的 Token：

```http
Authorization: Bearer <token>
```

获取 Token：

```bash
curl -X POST "https://api.amllhub.bikonoo.com/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"username":"demo_user","password":"<password>"}'
```

成功时 `data` 中包含 `token` 与 `user`；若账号开启了二次验证，会返回 `mfaRequired: true` 与 `mfaChallengeId`，需要再调用 `POST /api/v1/auth/login/mfa` 完成验证。

- Token 缺失或失效时返回 HTTP `401`，响应 `{"code":401,"message":"未登录"}`。
- 权限不足时返回 HTTP `403`，响应 `{"code":403,"message":"无权限"}` 或更具体的权限提示。
- `X-Service-Token` 与 `X-Sync-Token` 仅供内部服务（Worker、CI 定时任务）使用，不对外发放。

## 响应结构

### AMLL 原生接口（`/v1/lyrics/*`）

成功时统一使用 `ApiResponse<T>` 包装：

```typescript
export interface SuccessResponse<T> {
  /** 成功时固定为 200 */
  status: 200;
  /** 业务数据 */
  data: T;
}

export interface ErrorResponse {
  /** 与 HTTP 状态码一致，如 400 / 401 / 404 / 429 / 500 / 502 */
  status: number;
  /** 错误简述，如 "Bad Request"、"Not Found" */
  error: string;
  /** 具体错误原因 */
  message: string;
}

export type ApiResponse<T> = SuccessResponse<T> | ErrorResponse;
```

### LrcLib 兼容接口（`/v1/lrclib/*`）

成功时不加包装：搜索返回 `LrcLibItem[]`，获取返回 `LrcLibItem`。错误仍使用上面的 `ErrorResponse`。

### AMLL Hub 业务接口（`/api/v1/*`）

```typescript
export interface HubResponse<T> {
  /** 成功为 200；失败时通常与 HTTP 状态码一致，认证类接口可能返回业务错误码 */
  code: number;
  /** 成功为 "success"，失败为错误说明 */
  message: string;
  /** 业务数据，失败时可能省略或附带补充信息 */
  data?: T;
}
```

> **限流响应例外**：全站限流中间件会在任意路径（包括 `/v1/*`）直接返回 `429`，响应体为 `{"code":429,"message":"请求过于频繁，请稍后再试"}`，并带 `Retry-After` 响应头（单位：秒）。

## 通用约定

- **时间格式**：`/api/v1/*` 中的时间为 RFC 3339 字符串（如 `2026-01-15T08:30:00Z`）；`/v1/*` 的 `createdAt` 为 Unix 毫秒时间戳。
- **分页**：
  - `/v1/*` 使用 `page`（从 1 开始）与 `pageSize`（默认 50，上限 100），响应 `pagination` 包含 `page`、`pageSize`、`total`、`totalPages`、`hasMore`。
  - `/api/v1/*` 各模块分页字段略有差异（如 `limit` / `offset`、`page` / `limit`、`page` / `pageSize`），以具体接口说明为准；响应会回显实际生效的分页参数。
- **ID 语义**：`/v1/*` 的歌词 `id` 是由歌词文件名做 FNV-1a 哈希后截断得到的 53 位安全整数（`<= 9007199254740991`），一经生成永久不变。
- **空值处理**：查询参数为空字符串通常视为未传入；重复查询参数（如多个 `ncmMusicId`）在 `/v1/lyrics/get` 中按平台分别收集。

## 速率限制

限流粒度为「客户端 IP + 路径前缀最长匹配 + 固定时间窗（1 分钟）」。预检请求 `OPTIONS` 不计数。

| 路径前缀 | 限制 | 说明 |
| --- | --- | --- |
| `/v1/` | 30 次 / 分钟 | AMLL 兼容接口 |
| `/api/v1/auth/send-code`、`/api/v1/auth/login/mfa/send-code`、`/api/v1/auth/mfa/setup/send-code`、`/api/v1/auth/identity/code` | 5 次 / 分钟 | 验证码发送 |
| `/api/v1/auth/register` | 10 次 / 分钟 | 注册 |
| `/api/v1/auth/login` | 20 次 / 分钟 | 密码登录 |
| `/api/v1/auth` | 60 次 / 分钟 | 其余认证接口 |
| `/api/v1/lyrics/parse` | 30 次 / 分钟 | TTML 解析 |
| `/api/v1/search` | 120 次 / 分钟 | 词库搜索 |
| `/api/v1/lyrics` | 120 次 / 分钟 | 歌词文件读取 |
| `/api/v1/` | 300 次 / 分钟 | 业务接口兜底 |
| `/` | 600 次 / 分钟 | 全站兜底 |

超出限制时返回 HTTP `429`，响应头带 `Retry-After`：

```json
{
  "code": 429,
  "message": "请求过于频繁，请稍后再试"
}
```

- `/health`、`/api/v1/uploads/file`、`/api/v1/index/`、`/api/v1/store/artifacts` 不限流。
- 部署时可通过环境变量 `RATE_LIMIT_ENABLED=false` 关闭全站限流（仅供紧急排障）。

## 缓存策略

| 接口 | `Cache-Control` |
| --- | --- |
| `/v1/lyrics/get`（`id` 或 `filename` 精确匹配） | `public, max-age=31536000, immutable` |
| `/v1/lyrics/get`（平台 ID 匹配） | `public, max-age=3600` |
| `/v1/lyrics/search`、`/v1/lrclib/search` | `public, max-age=300` |
| `/v1/lrclib/get` | `public, max-age=3600` |
| `/v1/lrclib/get/{id}` | `public, max-age=31536000, immutable` |
| `GET /api/v1/lyrics/:folder/:filename` | `public, max-age=31536000, immutable` |
| `/v1/*` 返回歌词不存在（404） | `public, max-age=60` |

特定 `id` / `filename` 对应的歌词内容永久不变，客户端可长期缓存；模糊搜索、平台 ID 匹配的结果可能随词库更新变化，建议使用较短缓存。

## 错误码

| HTTP 状态码 | 业务码 | 含义 | 处理建议 |
| --- | --- | --- | --- |
| `400` | `400` | 请求参数缺失、格式错误或取值非法 | 对照接口参数表检查请求 |
| `401` | `401` | 未登录或 Token 失效 | 重新登录并更新 `Authorization` |
| `403` | `403` | 已登录但无权限（审核员 / 管理员接口） | 确认账号权限 |
| `404` | `404` | 资源不存在，如歌词、文档、投稿、插件 | 检查路径参数或查询条件 |
| `409` | `409` | 资源冲突（如文档 slug 已被占用） | 更换唯一标识后重试 |
| `413` | `413` | 上传文件超过大小限制 | 压缩或拆分文件 |
| `429` | `429` | 触发速率限制 | 按 `Retry-After` 退避重试，增加客户端防抖 |
| `500` | `500` | 服务端内部错误 | 稍后重试，持续出现时反馈问题 |
| `502` | `502` | 上游服务（搜索、在线音源等）不可用 | 稍后重试 |

认证相关接口可能返回业务错误码：`4001` 人机验证未通过；`4101`–`4106` 为一键登录 / 本机号码登录的专用状态码（票据无效、用户不存在、需要 MFA 等），具体以 `message` 为准。

## 在线调试

API 分组下的文档页右上角有 **API 调试** 按钮，正文中的接口标题下也有 **在线调试** 按钮。调试器可以填写路径 / 查询参数、请求体与 Bearer Token，直接向当前站点 API 发送请求，并查看状态码、耗时与响应内容，还可以一键复制 curl 命令。

## 版本说明

- **2026-12**：首版 API 文档上线，覆盖 `/v1/*` 兼容接口与 `/api/v1/*` 业务接口；`/v1/*` 为官方 AMLL TTML API 的兼容子集。
$api_doc_0$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-native',
  'AMLL 原生歌词接口',
  'api',
  'published',
  20,
  $api_doc_1$AMLL 原生接口提供词库的搜索与歌词获取能力，响应统一包装为 `{"status":200,"data":...}`。接口路径与官方 AMLL TTML API 一致，可作为官方服务的兼容替代。

## 搜索歌词

`GET /v1/lyrics/search`

在词库中按曲名、歌手、专辑、歌词正文或贡献者搜索歌词，返回 `SongItem` 列表与分页信息。

[[api:searchLyrics]]

### 请求参数

至少需要提供以下任意一个搜索参数，空字符串视为未传入：

| 参数名 | 类型 | 匹配逻辑 | 说明 |
| --- | --- | --- | --- |
| `q` | `string` | 模糊包含 | 同时搜索歌曲名、歌手名、专辑名和歌词正文 |
| `musicName` | `string` | 模糊包含 | 限定匹配曲名 |
| `artistName` | `string` | 模糊包含 | 限定匹配歌手名 |
| `albumName` | `string` | 模糊包含 | 限定匹配专辑名 |
| `lyricText` | `string` | 模糊包含 | 限定匹配歌词正文 |
| `authorId` | `string` | 严格相等 | TTML 贡献者的 GitHub ID |
| `authorUsername` | `string` | 严格相等 | TTML 贡献者的 GitHub 用户名 |

匹配规则：

- 如果同时传入 `q` 和其他搜索参数，**忽略 `q`**，优先使用其他参数。
- 多个非 `q` 参数之间为 **AND 交集** 关系。
- 只传 `authorId` / `authorUsername` 等过滤条件时，结果按提交时间 `commitTimestamp` 倒序返回。

### 分页参数

| 参数名 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `page` | `number` | 否 | `1` | 页码，从 1 开始；必须为正整数 |
| `pageSize` | `number` | 否 | `50` | 每页条数，取值 `1`–`100` |

- 传入非正整数、`0` 或超出范围的值将返回 `400`。
- 深分页保护：`page * pageSize` 不能超过 `10000`，否则返回 `400`。
- 只传分页参数而不带任何搜索参数仍会返回 `400`。

### 响应 Schema

```typescript
type SearchLyricsResponse = ApiResponse<{
  items: SongItem[];
  pagination: PaginationInfo;
}>;

interface PaginationInfo {
  /** 当前页码 */
  page: number;
  /** 每页条目数 */
  pageSize: number;
  /** 匹配到的总条目数（估算值，不受 page / pageSize 影响） */
  total: number;
  /** 总页数，total 为 0 时为 0 */
  totalPages: number;
  /** 当前页之后是否还有更多结果 */
  hasMore: boolean;
}
```

**字段说明：**

- 搜索结果的每一项中 `lyrics` 与 `format` 固定省略；当关键词命中歌词正文时，`matchContext.snippet` 会给出带 `<mark>` 高亮的歌词片段。
- `items` 长度不会超过 `pageSize`，末页可能少于 `pageSize`。
- `ApiResponse<T>` 见 [API 概览](/docs/api-overview#amll-原生接口v1lyrics)；`SongItem` 见下文数据模型。

### 示例请求

```bash
curl "https://api.amllhub.bikonoo.com/v1/lyrics/search?musicName=ME!&artistName=Taylor%20Swift&page=1&pageSize=20"
```

### 示例响应

```json
{
  "status": 200,
  "data": {
    "items": [
      {
        "id": 8713122671638320,
        "filename": "1702791169000-50747104-65652a93.ttml",
        "createdAt": 1702791169000,
        "musicNames": ["ME! (feat. Brendon Urie of Panic! At The Disco)"],
        "artistNames": ["Taylor Swift", "Brendon Urie"],
        "albumNames": ["ME! (feat. Brendon Urie of Panic! At The Disco)"],
        "ncmMusicIds": ["1361348080"],
        "qqMusicIds": [],
        "appleMusicIds": [],
        "spotifyIds": [],
        "isrcs": ["USUG11901494"],
        "authorIds": ["50747104"],
        "authorUsernames": ["Xionghaizi001"],
        "matchContext": {
          "snippet": "I never want to see you walk away\n<mark>'Cause one of these things is not like the others</mark>\nLiving in winter I am your summer"
        }
      }
    ],
    "pagination": {
      "page": 1,
      "pageSize": 20,
      "total": 1,
      "totalPages": 1,
      "hasMore": false
    }
  }
}
```

---

## 获取歌词

`GET /v1/lyrics/get`

按歌词 ID、文件名或平台 ID 获取一首歌的元数据及完整 TTML 歌词。

[[api:getLyric]]

### 请求参数

至少需要提供以下任意一个参数：

| 参数名 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `number` | 否 | 由歌词文件名生成的 53 位整数 ID，精确匹配（`<= 9007199254740991`） |
| `filename` | `string` | 否 | 歌词文件名，精确匹配，必须以 `.ttml` 结尾 |
| `ncmMusicId` | `string`（可重复） | 否 | 网易云音乐歌曲 ID |
| `qqMusicId` | `string`（可重复） | 否 | QQ 音乐歌曲 ID |
| `appleMusicId` | `string`（可重复） | 否 | Apple Music 歌曲 ID |
| `spotifyId` | `string`（可重复） | 否 | Spotify 歌曲 ID |
| `isrc` | `string`（可重复） | 否 | 国际标准音像制品编码 |
| `format` | `string` | 否 | 目前仅支持 `ttml`，传入其他值返回 `400` |

**匹配优先级：**

1. **`id` 优先级最高**，传入时忽略其他参数。
2. **`filename` 次之**，传入时忽略平台 ID 参数。
3. 仅提供多个平台 ID 时按 **AND 交集** 匹配，只返回匹配结果中最新的一条。需要旧版本歌词请使用 `id` 或 `filename` 精确获取。

> 精确匹配（`id` / `filename`）的歌词内容永久不变，响应头为 `Cache-Control: public, max-age=31536000, immutable`，客户端可长期缓存。

### 响应 Schema

```typescript
type GetLyricResponse = ApiResponse<SongItem>;
```

成功返回的 `SongItem` 包含完整 `lyrics`（TTML 字符串）与 `format: "ttml"`。

### 示例请求

```bash
curl "https://api.amllhub.bikonoo.com/v1/lyrics/get?filename=1768754400682-250306205-r6IrpmBd.ttml"
```

### 示例响应

```json
{
  "status": 200,
  "data": {
    "id": 269710089745311,
    "filename": "1768754400682-250306205-r6IrpmBd.ttml",
    "createdAt": 1768754400682,
    "musicNames": ["ME!", "ME! (feat. Brendon Urie of Panic! At The Disco)"],
    "artistNames": ["Brendon Urie", "Taylor Swift"],
    "albumNames": ["Lover"],
    "ncmMusicIds": ["1361348080", "1382781549"],
    "qqMusicIds": ["0032UZe62rZk9K"],
    "appleMusicIds": ["1468058706"],
    "spotifyIds": ["2Rk4JlNc2TPmZe2af99d45"],
    "isrcs": ["USUG11901494"],
    "authorIds": ["108002475", "132769718", "207428447", "250306205", "34237075", "50747104"],
    "authorUsernames": [
      "SteamFinder",
      "Xionghaizi001",
      "Y-CIAO",
      "apoint123",
      "kid1412520",
      "kid141252010"
    ],
    "lyrics": "<tt xmlns=\"http://www.w3.org/ns/ttml\">...</tt>",
    "format": "ttml"
  }
}
```

---

## SongItem 数据模型

`/v1/lyrics/search` 与 `/v1/lyrics/get` 共用的歌曲元数据与歌词模型：

```typescript
export interface SongItem {
  /** 由歌词文件名生成的 53 位整数 ID */
  id: number;
  /** 歌词文件名 */
  filename: string;
  /** 条目创建时刻（Unix 毫秒时间戳，由文件名派生） */
  createdAt: number;
  /** 歌曲名列表 */
  musicNames: string[];
  /** 歌手名列表 */
  artistNames: string[];
  /** 专辑名列表 */
  albumNames: string[];
  /** 网易云音乐 ID 列表 */
  ncmMusicIds: string[];
  /** QQ 音乐 ID 列表 */
  qqMusicIds: string[];
  /** Apple Music ID 列表 */
  appleMusicIds: string[];
  /** Spotify ID 列表 */
  spotifyIds: string[];
  /** ISRC 编码列表 */
  isrcs: string[];
  /** TTML 贡献者的 GitHub ID 列表 */
  authorIds: string[];
  /** TTML 贡献者的 GitHub 用户名列表 */
  authorUsernames: string[];
  /** TTML 歌词内容；仅在 /v1/lyrics/get 返回，搜索接口省略 */
  lyrics?: string;
  /** 歌词格式；仅在 /v1/lyrics/get 返回，固定为 "ttml" */
  format?: "ttml";
  /** 歌词正文命中上下文；仅搜索接口在正文命中时返回 */
  matchContext?: {
    /** 带 <mark> 高亮标记的歌词片段 */
    snippet: string;
  };
}
```

## 错误码

| HTTP 状态码 | `error` | 场景 | 处理建议 |
| --- | --- | --- | --- |
| `400` | `Bad Request` | 缺少有效搜索参数 / 参数格式错误 / `page * pageSize > 10000` / 不支持的 `format` | 对照参数表修正请求 |
| `404` | `Not Found` | 没有找到匹配的歌词 | 检查 ID、文件名或筛选条件 |
| `429` | — | 超过速率限制（返回 `{code,message}` 格式） | 按 `Retry-After` 退避重试 |
| `500` | `Internal Server Error` | 服务内部错误 | 稍后重试 |
| `502` | `Bad Gateway` | 搜索服务等上游不可用 | 稍后重试 |

## 与官方 API 的差异

- 只实现 `/v1/lyrics/search` 与 `/v1/lyrics/get`，未提供 `/v1/lyrics/list`、`/v1/status`、`/v1/webhook/sync`。
- 分页只支持 `page` / `pageSize` 偏移分页，不返回 `nextCursor`，不支持 `cursor` / `before` 参数。
- 速率限制为单 IP **30 次 / 分钟**（官方口径为 50 次 / 秒），高频客户端建议做本地缓存与节流。
$api_doc_1$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-lrclib',
  'LrcLib 兼容接口',
  'api',
  'published',
  30,
  $api_doc_2$LrcLib 兼容接口提供与 LrcLib 协议相近的搜索、模糊匹配与按 ID 获取能力，歌词内容由本站 TTML 歌词转换而来（纯文本与 LRC 格式）。

**响应差异**：成功时不使用 `ApiResponse<T>` 包装，搜索直接返回 `LrcLibItem[]`，获取直接返回 `LrcLibItem`；错误使用 AMLL 风格 `{"status":400,"error":"Bad Request","message":"..."}`。

## 搜索歌词

`GET /v1/lrclib/search`

[[api:lrcLibSearch]]

### 请求参数

至少提供一个搜索参数（空字符串视为未传入）：

| 参数名 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `q` | `string` | 否 | 模糊搜索歌曲名、歌手名、专辑名和歌词正文；同时传入其他参数时忽略 `q` |
| `track_name` | `string` | 否 | 限定匹配曲名 |
| `artist_name` | `string` | 否 | 限定匹配歌手名 |
| `album_name` | `string` | 否 | 限定匹配专辑名 |
| `page` | `number` | 否 | 页码，默认 `1`，必须为正整数 |
| `pageSize` | `number` | 否 | 每页条数，默认 `50`，取值 `1`–`100` |

- 多个搜索参数之间为 AND 交集。
- `page * pageSize` 不得超过 `10000`，否则返回 `400`。
- 响应头 `Cache-Control: public, max-age=300`。

### 响应 Schema

```typescript
type LrcLibSearchResponse = LrcLibItem[];
```

### 示例请求

```bash
curl "https://api.amllhub.bikonoo.com/v1/lrclib/search?track_name=ME!&artist_name=Taylor%20Swift&page=1&pageSize=10"
```

### 示例响应

```json
[
  {
    "id": 269710089745311,
    "name": "ME!",
    "trackName": "ME!",
    "artistName": "Brendon Urie",
    "albumName": "Lover",
    "duration": 185.8,
    "instrumental": false,
    "plainLyrics": "I promise that you'll never find another like me\n...",
    "syncedLyrics": "[00:00.00] I promise that you'll never find another like me\n..."
  }
]
```

---

## 模糊匹配

`GET /v1/lrclib/get`

按歌曲名与歌手名进行模糊匹配，返回匹配度最高的一条歌词。

[[api:lrcLibGet]]

### 请求参数

| 参数名 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `track_name` | `string` | 是 | 歌曲名；缺失返回 `400` |
| `artist_name` | `string` | 是 | 歌手名；缺失返回 `400` |
| `album_name` | `string` | 否 | 专辑名，用于提高匹配精确度 |

- 匹配会先按歌名、歌手做归一化相似度筛选；低于阈值的候选直接忽略，没有足够匹配的候选时返回 `404`。
- 响应头 `Cache-Control: public, max-age=3600`。

### 示例请求

```bash
curl "https://api.amllhub.bikonoo.com/v1/lrclib/get?track_name=ME!&artist_name=Taylor%20Swift&album_name=Lover"
```

### 示例响应

```json
{
  "id": 269710089745311,
  "name": "ME!",
  "trackName": "ME!",
  "artistName": "Brendon Urie",
  "albumName": "Lover",
  "duration": 185.8,
  "instrumental": false,
  "plainLyrics": "I promise that you'll never find another like me\n...",
  "syncedLyrics": "[00:00.00] I promise that you'll never find another like me\n..."
}
```

---

## 根据 ID 获取歌词

`GET /v1/lrclib/get/{id}`

通过歌词 ID 精确获取 LrcLib 格式歌词。

[[api:lrcLibGetById]]

### 路径参数

| 参数名 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `number` | 是 | 无符号整数，范围 `0`–`9007199254740991`；非法格式返回 `400` |

响应头 `Cache-Control: public, max-age=31536000, immutable`。

### 示例请求

```bash
curl "https://api.amllhub.bikonoo.com/v1/lrclib/get/269710089745311"
```

响应结构与上节 `LrcLibItem` 相同；歌词不存在时返回 `404`：

```json
{
  "status": 404,
  "error": "Not Found",
  "message": "No lyrics found for the provided query."
}
```

---

## LrcLibItem 数据模型

```typescript
export interface LrcLibItem {
  /** AMLL 歌词 ID（由歌词文件名派生的 53 位整数） */
  id: number;
  /** 歌曲名（musicNames 的第一项） */
  name: string;
  /** 歌曲名（与 name 相同，兼容 LrcLib 字段） */
  trackName: string;
  /** 歌手名（artistNames 的第一项） */
  artistName: string;
  /** 专辑名（albumNames 的第一项，无则空串） */
  albumName: string;
  /** 时长（秒，取所有歌词行最大结束时间） */
  duration: number;
  /** 是否为纯音乐，当前固定为 false */
  instrumental: boolean;
  /** 纯文本歌词，可能为 null */
  plainLyrics: string | null;
  /** LRC 格式带时间轴歌词，可能为 null */
  syncedLyrics: string | null;
}
```

- 歌词由 TTML 转换：背景和声行以括号包裹，`syncedLyrics` 按开始时间排序（同时间主行在前）。
- 只有第一个曲名 / 歌手 / 专辑会映射到 `name` / `artistName` / `albumName`。

## 错误码

| HTTP 状态码 | 场景 | 响应示例 |
| --- | --- | --- |
| `400` | 缺少 `track_name` / `artist_name`，或 ID / 分页参数非法 | `{"status":400,"error":"Bad Request","message":"Both 'track_name' and 'artist_name' are required for precise matching."}` |
| `404` | 未找到匹配歌词 | `{"status":404,"error":"Not Found","message":"No lyrics found for the provided query."}` |
| `429` | 超过速率限制 | `{"code":429,"message":"请求过于频繁，请稍后再试"}` |
| `500` / `502` | 服务内部错误 / 上游不可用 | `{"status":500,"error":"Internal Server Error","message":"An internal error occurred."}` |

> 速率限制与缓存约定同 [API 概览](/docs/api-overview#速率限制)，`/v1/*` 为单 IP 30 次 / 分钟。
$api_doc_2$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-hub-library',
  '曲库与歌词',
  'api',
  'published',
  40,
  $api_doc_3$本站的搜索、曲库、歌词文件、无歌词记录与同步运行状态接口（`/api/v1/*`）。

除特别注明外，成功响应统一为 `{"code":200,"message":"success","data":...}`，失败为 `{"code":<状态码>,"message":"<错误说明>"}`；需要登录的接口使用 `Authorization: Bearer <token>`。通用鉴权、限流与错误码见 [API 概览](/docs/api-overview)。

## 搜索与曲库

### 搜索词库

搜索词库歌曲或社区内容。

[[api:hubSearch]]

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `q` | `string` | 否 | — | 搜索关键词；空串返回空结果 |
| `field` | `string` | 否 | `all` | 取值：`all` / `song` / `artist` / `album` / `id` / `lyric` / `author` / `community`；非法值返回 `400` |
| `limit` | `number` | 否 | `20` | 每页条数，范围 `1`–`100` |
| `offset` | `number` | 否 | `0` | 偏移量，范围 `0`–`10000` |
| `all` | `boolean` | 否 | — | `all=true` 时忽略 `limit`，最多返回 10000 条 |

**响应 `data`：**

```typescript
export interface SearchResult {
  hits: SearchHit[];
  /** 仅 field=community 时返回：投稿 / 歌词占位 / 歌词请愿命中 */
  communityHits?: CommunityHit[];
  totalHits: number;
  limit: number;
  offset: number;
  processingTimeMs: number;
}

export interface SearchHit {
  id: string;
  musicNames: string[];
  artists: string[];
  albums: string[];
  /** 平台 ID 映射，如 { ncm: [...], qq: [...], spotify: [...], apple: [...] } */
  platformIds: Record<string, string[]>;
  rawLyricFile: string;
  wordCount: number;
  lineCount: number;
  commitTimestamp?: number;
  /** 歌词正文命中片段 */
  lyricSnippet?: string;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  ttmlAuthorUsername?: string;
}

export interface CommunityHit {
  kind: 'submission' | 'placeholder' | 'request';
  id: number;
  title: string;
  artist: string;
  album: string;
  status: string;
  closeReason?: string;
  ownerName: string;
  ownerDisplayName: string;
  ownerAvatar: string;
  itemCount: number;
  doneCount: number;
  supportCount: number;
  requestCount: number;
  createdAt: string;
}
```

```bash
curl "https://api.amllhub.bikonoo.com/api/v1/search?q=ME!&field=all&limit=10"
```

### 搜索页各 Tab 命中数

返回搜索页各 Tab 的命中数。

[[api:hubSearchCounts]]

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `q` | `string` | 否 | 搜索词；为空时全部计数为 0 |

响应 `data`：

```json
{
  "totals": {
    "all": 12,
    "song": 3,
    "artist": 2,
    "album": 1,
    "lyric": 6,
    "id": 0,
    "author": 0,
    "user": 0,
    "community": 0
  },
  "userMore": false
}
```

### 旧歌词站搜索兼容

[[api:hubLegacySearch]]

兼容旧歌词站的搜索接口，请求体为 JSON：

```json
{ "query": "ME!", "type": "all" }
```

`type` 支持 `all`（默认）/ `title` / `artist` / `album` / `id` / `lyric`。响应为裸数组（不包装），每项包含 `platform`（固定 `raw-lyrics`）、`id`、`title`、`titles`、`artist`、`artists`、`album`、`albums`、`authorIds`、`authorNames`、`ncmIds`、`qqIds`、`amIds`、`spotifyIds`、`file`、`score`、`lyricMatches`。`query` 为空或类型非法时返回 `200` 与空数组。

### 按平台 ID 批量查询

按平台批量查询曲库中的歌曲。

[[api:hubBatch]]

请求体：

```json
{ "platform": "ncm", "ids": ["1361348080", "1382781549"] }
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `platform` | `string` | 是 | `ncm` / `qq` / `spotify` / `apple` |
| `ids` | `string[]` | 是 | 平台歌曲 ID 列表，最多 500 个 |

响应 `data` 为 `BatchItem[]`：`id`（前端可识别歌曲 ID）、`musicNames`、`artists`、`albums`、`platformIds`（`Record<string,string>`）、`rawLyricFile`、`minioPath`。未命中的 ID 不会出现在结果中。

### 词库统计

词库统计。

[[api:hubStats]]

```typescript
export interface Stats {
  totalSongs: number;
  totalArtists: number;
  totalAlbums: number;
  totalWords: number;
  totalLines: number;
  platformDistribution: Record<string, number>;
  lastSyncAt: string;
}
```

### 最新收录

最新收录歌曲列表，无参数。

[[api:hubLatestSongs]]

响应 `data` 为 `LatestSongItem[]`：`id`、`songId`、`ncmId`、`qqId`、`title`、`artist`、`coverUrl`、`rawLyricFile`。

---

## 歌词文件与解析

### 获取歌词文件（TTML）

获取 TTML 歌词文件内容。

[[api:hubLyricFile]]

| 路径参数 | 说明 |
| --- | --- |
| `folder` | 目录枚举：`raw-lyrics` / `ncm-lyrics` / `qq-lyrics` / `spotify-lyrics` / `am-lyrics` |
| `filename` | `raw-lyrics` 传完整文件名（如 `1768754400682-250306205-r6IrpmBd.ttml`）；其他目录传平台歌曲 ID，后缀 `.ttml` 会自动去除 |

- 成功返回 `200`，`Content-Type: application/ttml+xml; charset=utf-8`，带 `ETag` 与 `Cache-Control: public, max-age=31536000, immutable`。
- `HEAD` 只返回状态码与响应头，适合探测歌词是否存在。
- 参数非法返回 `400` 纯文本；歌词不存在返回 `404` 纯文本 `lyric not found: <id>`（非平台目录请求会异步记录到无歌词统计）。

### 查询歌词历史版本

查询与指定歌词共享平台 ID 的全部历史版本（按提交时间倒序）。

[[api:hubLyricVersions]]

响应 `data`：

```typescript
export interface LyricVersionsResult {
  rawLyricFile: string;
  musicNames: string[];
  artists: string[];
  versions: {
    id: number;
    rawLyricFile: string;
    musicNames: string[];
    artists: string[];
    albums: string[];
    platformIds: Record<string, string[]>;
    wordCount: number;
    lineCount: number;
    commitTimestamp?: number | null;
    ttmlAuthorGithub?: string;
    ttmlAuthorGithubLogin?: string;
    createdAt: string;
    isLatest: boolean;
  }[];
}
```

### 解析歌词并返回结构化预览

解析指定 `raw-lyrics` 目录下的 TTML 文件并返回结构化歌词，供搜索页预览使用。

[[api:hubLyricView]]

响应 `data` 为 `LyricViewResponse`：`metadata: Record<string, string[]>` 与 `lines: LyricViewLine[]`。每行包含 `startTime`、`endTime`、`text`、`translatedLyric?`、`romanLyric?`、`isBg`、`isDuet`、`key?`、`words?`（逐字 `startTime` / `endTime` / `word` / `romanWord?` / `emptyBeat?`）。

- 歌词不存在返回 `404`；文件超过大小上限返回 `400`。

### 解析任意 TTML 文本

解析任意 TTML 文本，响应结构与 `/lyrics/view/:filename` 相同。

[[api:hubLyricParse]]

- 请求体为原始 TTML 文本：`Content-Type: text/plain`（最多读取 2 MiB）。
- 请求体为空返回 `400`（`TTML 内容为空`）。

```bash
curl -X POST "https://api.amllhub.bikonoo.com/api/v1/lyrics/parse" \
  -H 'Content-Type: text/plain' \
  --data-binary @lyric.ttml
```

---

## 无歌词记录

### 无歌词排行榜

[[api:hubNotFoundRanking]]

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `limit` | `number \| "all"` | 否 | `all` | 返回条数；非正整数按 `all` 处理 |
| `offset` | `number` | 否 | `0` | 偏移量，负数归零 |
| `days` | `number` | 否 | `7` | 统计最近天数，小于 1 按 7 处理 |
| `platform` | `string` | 否 | — | 限定平台，如 `ncm` |

响应 `data`：`{ total, returned, requestedLimit, limit, offset, days, items }`。`items` 每项（`RankingItem`）：`id`、`platform`、`platformId`、`songName`、`artists[]`、`cover`、`album`、`requestCount`、`firstSeenAt`、`lastSeenAt`、`category`。

### 无歌词统计

[[api:hubNotFoundStats]]

响应 `data`：`totalNotFound`、`totalPureMusic`、`totalCloudMusic`、`newThisWeek`、`platformDistribution`（`{platform,count}[]`）、`top10`（`RankingItem[]`）。

### 纯音乐与云盘音乐白名单

`GET /api/v1/pure-music-whitelist`、`GET /api/v1/cloud-music-whitelist`

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `page` | `number` | `1` | 页码 |
| `limit` | `number` | `100` | 每页条数，范围 `1`–`1000`，越界回退 100 |

响应 `data`：`{ total, page, limit, items }`，每项包含 `id`、`platform`、`platformId`、`songName`、`reason`、`detectedAt`、`detectedBy`、`createdAt`。

---

## 同步与运行状态

### 触发词库同步

`POST /api/v1/sync`

触发词库同步任务（从远程歌词库拉取索引并更新）。

- 需要在请求头携带 `X-Sync-Token`（服务端 `SYNC_TRIGGER_TOKEN` / `SERVICE_TOKEN` 配置的共享密钥）；未配置或密钥不匹配返回 `403`。
- 可选请求头 `X-Triggered-By`：`api`（默认）/ `cron` / `github_action`，其他值按 `api` 记录。

```bash
curl -X POST "https://api.amllhub.bikonoo.com/api/v1/sync" \
  -H "X-Sync-Token: $SYNC_TOKEN" \
  -H 'X-Triggered-By: cron'
```

### 同步状态

查询最近一次同步运行状态。

[[api:hubSyncStatus]]

### 健康检查

健康检查，可用来探测实例存活与同步 leader 状态。

[[api:hubHealth]]

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "status": "ok",
    "leaders": {},
    "loginRisk": { "enabled": true, "locationEnabled": false }
  }
}
```

### WebSocket

- `GET /ws/viewers`：在线人数统计推送。
- `GET /ws/notifications`：登录用户的消息通知推送（需携带登录 Token）。
$api_doc_3$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-lyric-plays',
  '歌词播放量与排行榜',
  'api',
  'published',
  45,
  $api_doc_4$歌词播放量统计与歌词播放排行榜接口（`/api/v1/lyric-plays/*`），均为公开只读接口，无需鉴权。

## 统计口径

- 每次成功获取曲库歌词计为一次播放：站内接口 `GET /api/v1/lyrics/{folder}/{filename}`、`GET /api/v1/lyrics/view/{filename}`，以及 AMLL 兼容接口 `GET /v1/lyrics/get`、`GET /v1/lrclib/get`、`GET /v1/lrclib/get/{id}`。
- 同一歌曲分组的多个历史版本共享播放量（按 `song_groups.group_id` 归并）。
- 去重规则：同一登录用户（或匿名 IP + 设备号）每天对同一首歌最多计 3 次。
- 数据自功能上线起开始累积，不回溯历史；日/周/月榜按 `Asia/Shanghai` 时区的自然日聚合（周榜从周一起算），总榜累计全部历史。
- 排行榜仅展示前 100 名；默认每页 20 条。

## 歌词播放排行榜

`GET /api/v1/lyric-plays/ranking`

[[api:lyricPlayRanking]]

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `period` | `string` | 否 | `week` | 榜单周期：`day`（日榜）/ `week`（周榜）/ `month`（月榜）/ `total`（总榜）；其他值返回 `400` |
| `page` | `number` | 否 | `1` | 页码，正整数；超过前 100 名范围时返回空列表 |
| `pageSize` | `number` | 否 | `20` | 每页条数，范围 `1`–`100` |

**响应 `data`：**

```typescript
export interface LyricPlayRankingResult {
  period: 'day' | 'week' | 'month' | 'total';
  rangeStart?: string;  // 日/周/月榜起始日期（YYYY-MM-DD）；总榜不返回
  rangeEnd?: string;    // 截止日期（YYYY-MM-DD）；总榜不返回
  page: number;
  pageSize: number;
  /** 前 100 名内的歌曲总数（最大 100） */
  total: number;
  generatedAt: string;
  items: LyricPlayRankingItem[];
}

export interface LyricPlayRankingItem {
  rank: number;
  groupId: number;
  songId: number;
  rawLyricFile: string;
  musicNames: string[];
  artists: string[];
  albums: string[];
  /** 平台 ID 映射，如 { ncm: [...], qq: [...], spotify: [...], apple: [...] } */
  platformIds: Record<string, string[]>;
  playCount: number;
  wordCount: number;
  lineCount: number;
  commitTimestamp?: number;
  ttmlAuthorGithub?: string;
  ttmlAuthorGithubLogin?: string;
  ttmlAuthorUsername?: string;
}
```

示例：

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "period": "week",
    "rangeStart": "2026-12-14",
    "rangeEnd": "2026-12-18",
    "page": 1,
    "pageSize": 20,
    "total": 100,
    "generatedAt": "2026-12-18T12:00:00+08:00",
    "items": [
      {
        "rank": 1,
        "groupId": 13443,
        "songId": 13443,
        "rawLyricFile": "1796980522478-176552149-iCwf4Dgj.ttml",
        "musicNames": ["Everything's Alright"],
        "artists": ["Laura Shigihara"],
        "albums": ["To the Moon"],
        "platformIds": { "ncm": ["1931234567"] },
        "playCount": 123,
        "wordCount": 300,
        "lineCount": 40,
        "ttmlAuthorGithubLogin": "Xionghaizi001",
        "ttmlAuthorUsername": "xionghaizi"
      }
    ]
  }
}
```

- `period` 非法、`page` 非正整数、`pageSize` 超出 1–100 时返回 `400`。

## 批量查询歌词播放量

`GET /api/v1/lyric-plays/counts`

[[api:lyricPlayCounts]]

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `files` | `string` | 是 | — | 歌词文件名（`rawLyricFile`），逗号分隔，也支持重复传参；最多 100 个，单个长度不超过 255 |

**响应 `data`：**

```typescript
export interface LyricPlayCountsResult {
  /** 文件名 → 总播放量；不在曲库中的文件返回 0 */
  counts: Record<string, number>;
}
```

示例：

```bash
curl "https://api.amllhub.bikonoo.com/api/v1/lyric-plays/counts?files=1796980522478-176552149-iCwf4Dgj.ttml"
```

```json
{
  "code": 200,
  "message": "success",
  "data": {
    "counts": {
      "1796980522478-176552149-iCwf4Dgj.ttml": 123
    }
  }
}
```

- 同一歌曲分组的多个历史版本返回相同的分组总播放量。
- 缺少 `files`、文件名过长或超过 100 个时返回 `400`。
$api_doc_4$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-hub-community',
  '投稿与社区',
  'api',
  'published',
  50,
  $api_doc_5$本站的投稿、社区互动、歌词请愿、歌词制作占位与每日推荐接口（`/api/v1/*`）。

除特别注明外，成功响应统一为 `{"code":200,"message":"success","data":...}`，失败为 `{"code":<状态码>,"message":"<错误说明>"}`；需要登录的接口使用 `Authorization: Bearer <token>`。通用鉴权、限流与错误码见 [API 概览](/docs/api-overview)。

## 投稿与社区

### 投稿公开浏览

以下接口均为公开只读（`OptionalAuth`，携带登录态时会返回额外字段）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/submissions` | 投稿列表；参数 `page`（默认 1）、`limit`（1–200，默认 50）、`mode`、`status`（默认 `all`）、`language`、`search` |
| `GET /api/v1/submissions/:id` | 投稿详情 |
| `GET /api/v1/submissions/:id/ttml` | 投稿 TTML 纯文本（`text/plain; charset=utf-8`） |
| `GET /api/v1/submissions/:id/versions` | 歌词文件版本列表 |
| `GET /api/v1/submissions/:id/versions/:versionId/ttml` | 指定版本的 TTML 纯文本 |
| `GET /api/v1/submissions/:id/comments` | 投稿评论列表 |
| `GET /api/v1/submissions/:id/petitions` | 关联的歌词请愿 |
| `GET /api/v1/submissions/:id/placeholders` | 关联的歌词制作占位 |

**`GET /api/v1/submissions` 的 `mode`：**

- `square`：投稿广场，匿名可访问。
- `creator`（默认）：我的投稿，需要登录。
- `review`：待我审核的投稿，需要登录。
- `reviewer`：全部投稿，需要审核员权限。

未登录用户只能以 `mode=square` 访问，否则返回 `401`。响应 `data` 为 `{ total, items }`。

[[api:hubSubmissions]]

[[api:hubSubmissionDetail]]

[[api:hubSubmissionTtml]]

### 投稿创建与维护（需登录）

`POST /api/v1/submissions` 创建投稿，请求体为 JSON：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `title` | `string` | 歌曲名 |
| `metadata` | `object` | 投稿元数据（校验后写入） |
| `fileName` | `string` | 歌词文件名 |
| `tempKey` | `string` | 通过 `/api/v1/uploads/ttml` 上传后返回的临时对象 key |
| `notes` | `string` | 备注 |
| `tags` | `string[]` | 标签 |
| `language` | `string` | 主语言 |
| `languages` | `string[]` | 多选语言列表 |
| `isUnrearranged` | `boolean` | 是否上传未重排歌词 |
| `unrearrangedReason` | `string` | 未重排原因（`isUnrearranged=true` 时） |
| `submissionType` | `string` | `new`（新歌词，默认）/ `revision`（修正已有歌词） |
| `targetSongId` | `number` | 修正投稿指向的曲库歌曲 ID |
| `targetRawLyricFile` | `string` | 修正投稿指向的原歌词文件名 |
| `diffSnapshot` | `object` | 修正差异快照 |
| `petitionIds` | `number[]` | 关联的歌词请愿 ID（草稿不绑定） |
| `placeholderItemIds` | `number[]` | 关联的歌词制作占位条目 ID（草稿不绑定） |
| `type` | `string` | 投稿分类 |
| `status` | `string` | 投稿状态（默认由服务端处理） |

响应 `data`：`{ id }`；若关联请愿 / 占位失败会附带 `petitionLinkFailed: true` / `placeholderLinkFailed: true`；超出单投稿可关联上限时附带 `ignored: <忽略数量>`。

**其余需登录接口：**

| 方法与路径 | 说明 |
| --- | --- |
| `PUT /api/v1/submissions/:id/file` | 更新投稿文件 |
| `PUT /api/v1/submissions/:id/content` | 保存投稿者编辑器生成的 TTML 内容 |
| `PUT /api/v1/submissions/:id/versions/current` | 切换当前版本；body `{ versionId }` |
| `POST /api/v1/submissions/:id/close` | 关闭投稿 |
| `GET /api/v1/submissions/:id/edit-context` | 投稿者编辑器上下文 |
| `POST /api/v1/submissions/:id/comments` | 发表评论 |
| `POST /api/v1/submissions/:id/revision/adopt` | 投稿者采用审核员修订版 |
| `POST /api/v1/submissions/:id/revision/reject` | 投稿者退回修订版 |
| `DELETE /api/v1/submissions/:id/petitions/:requestId` | 取消关联请愿 |
| `DELETE /api/v1/submissions/:id/placeholders/:itemId` | 取消关联占位条目 |
| `POST /api/v1/uploads/ttml` | 上传 TTML 临时文件（multipart 字段 `file`），返回 `{ fileName, tempKey }` |
| `POST /api/v1/uploads/audio` | 上传音频（multipart） |
| `POST /api/v1/submissions/validate` | 校验 TTML 内容 |
| `GET /api/v1/uploads/file/*key` | 读取上传的音频 / 封面文件流（公开，不限流） |

**审核员接口**（`RequireReviewer`）：`POST /api/v1/submissions/:id/review`、`/mark-reviewing`、`/review-heartbeat`、`/release-review`、`GET /api/v1/submissions/:id/editor-context`、`POST /api/v1/submissions/:id/revision`、`GET /api/v1/submissions/:id/revision/ttml`。审核统计接口：`GET /api/v1/submissions/stats`、`/stats/trend`、`/stats/quality`、`/stats/reviewers`（审核员及以上）以及 `GET /api/v1/submissions/stats` 的可选过滤参数。

---

## 歌词请愿

### 歌词请愿列表

[[api:hubLyricRequests]]

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `page` | `number` | `1` | 页码 |
| `pageSize` | `number` | `12` | 每页条数 |
| `status` | `string` | — | 按状态过滤，如 `pending` / `completed` |
| `q` | `string` | — | 搜索歌名 / 歌手 |
| `sort` | `string` | — | 排序方式，`hot` 为热门 |

响应 `data`：`{ items, total, page, pageSize }`。`items` 每项包含请愿本体字段（`id`、`songName`、`artist`、`album`、`ncmId`、`qqId`、`spotifyId`、`appleMusicId`、`hasAppleTtml`、`extraInfo`、`note`、`status`、`requesterName`、`requesterInfo`、`supportCount`、`requestCount`、`completedAt`、`createdAt`、`updatedAt`）以及 `submissionStatus`、`supported`、`commentCount`、`supporters[]`；详情接口额外返回 `timeline`、`comments`。

### 热门歌词请愿

[[api:hubLyricRequestHot]]

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `limit` | `number` | `6` | 返回条数，范围 `1`–`20` |

只返回 `pending` 状态的热门请愿，响应结构同列表接口。

### 请愿详情与评论

- `GET /api/v1/lyric-requests/:id`：请愿详情，包含时间线 `timeline` 与评论 `comments`。
- `GET /api/v1/lyric-requests/:id/comments`：评论列表。

### 请愿登录接口

| 方法与路径 | 说明 |
| --- | --- |
| `POST /api/v1/lyric-requests` | 发起请愿；body：`songName`（必填）、`artist`（必填）、`album`、`ncmId`、`qqId`、`spotifyId`、`appleMusicId`、`hasAppleTtml`、`extraInfo`、`note` |
| `GET /api/v1/lyric-requests/mine` | 我发起的请愿 |
| `PUT /api/v1/lyric-requests/:id` | 修改请愿（仅发起人） |
| `DELETE /api/v1/lyric-requests/:id` | 撤回请愿（仅发起人） |
| `POST /api/v1/lyric-requests/:id/support` | 支持 / 取消支持（切换） |
| `POST /api/v1/lyric-requests/:id/comments` | 发表评论；body `{ content }` |
| `POST /api/v1/lyric-requests/match` | 按歌名 / 歌手匹配可关联的请愿 |
| `POST /api/v1/admin/lyric-requests/:id/status` | 设置请愿状态（管理员） |

[[api:hubLyricRequestCreate]]

同一歌曲已存在进行中的请愿时不会重复创建，而是合并请求并返回 `merged: true`（`message` 提示「这首歌已经有请愿了，已为你增加一次请愿」）。

---

## 歌词制作占位

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/v1/lyric-placeholders` | 公开 | 占位列表；参数 `page`（默认 1）、`pageSize`（默认 12）、`status`、`q` |
| `GET /api/v1/lyric-placeholders/:id` | 公开 | 占位详情（含条目、关联与时间线） |
| `GET /api/v1/lyric-placeholders/:id/comments` | 公开 | 占位评论列表 |
| `GET /api/v1/lyric-placeholders/mine` | 登录 | 我发布的占位 |
| `POST /api/v1/lyric-placeholders` | 登录 | 发布占位 |
| `PUT /api/v1/lyric-placeholders/:id` | 登录 | 修改占位（仅发布者） |
| `DELETE /api/v1/lyric-placeholders/:id` | 登录 | 删除占位（仅发布者） |
| `POST /api/v1/lyric-placeholders/:id/close` | 登录 | 关闭占位 |
| `POST /api/v1/lyric-placeholders/:id/comments` | 登录 | 发表评论；body `{ content }` |
| `POST /api/v1/lyric-placeholders/match` | 登录 | 按 `{ songName, artist }` 匹配可绑定的占位条目，返回 `{ items: PlaceholderMatchItem[] }` |

[[api:hubPlaceholders]]

列表响应 `data`：`{ items, total, page, pageSize }`；详情响应包含 `items[]`、`links[]`、`timeline[]`、`comments[]` 等字段。

---

## 每日推荐

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/v1/daily-recommendations` | 公开 | 全部每日推荐列表 |
| `GET /api/v1/daily-recommendations/today` | 公开 | 今日推荐；当天没有推荐时 `data` 为 `null` |
| `GET /api/v1/daily-recommendations/date/:date` | 公开 | 指定日期（`YYYY-MM-DD`）推荐；没有时 `data` 为 `null` |
| `GET /api/v1/daily-recommendations/image/*key` | 公开 | 推荐封面图片流 |
| `GET /api/v1/daily-recommendations/like/:id` | 登录 | 点赞状态 `{ liked, likeCount }` |
| `POST /api/v1/daily-recommendations/like/:id` | 登录 | 点赞 / 取消点赞（切换） |
| `POST /api/v1/daily-recommendations` | 登录 | 提交每日推荐（multipart，含封面） |
| `POST /api/v1/daily-recommendations/upload-temp`、`/upload-temp-from-url` | 登录 | 上传临时封面 / 从 URL 拉取封面 |
| `GET /api/v1/daily-recommendations/check-date?date=` | 登录 | 检查日期是否已被占用 `{ available }` |
| `GET /api/v1/daily-recommendations/submissions`、`/:id` | 登录 | 我的推荐提交列表 / 详情 |

[[api:hubDailyRecs]]

[[api:hubDailyRecToday]]

推荐条目字段：`id`、`date`、`songName`、`artist`、`coverKey`、`ncmId`、`qqId`、`comment`、`submitter`、`submitterInfo`、`status`、`likeCount`、`createdAt`、`updatedAt`。
$api_doc_5$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-hub-store-users',
  '插件与用户',
  'api',
  'published',
  60,
  $api_doc_6$本站的插件商店与用户资料接口（`/api/v1/*`）。

除特别注明外，成功响应统一为 `{"code":200,"message":"success","data":...}`，失败为 `{"code":<状态码>,"message":"<错误说明>"}`；需要登录的接口使用 `Authorization: Bearer <token>`。通用鉴权、限流与错误码见 [API 概览](/docs/api-overview)。

## 插件商店

插件商店按通道分为两类插件：

- **Tool 插件**（`trusted-js` 功能插件、`theme` 主题包）：ZIP 插件包，根目录包含 `manifest.json`，适用于 AMLL TTML Tool。
- **AMLL Player 插件**（`amll-player`）：单文件 `.js` 扩展，文件头用 `// @key value` 注释声明元数据，适用于 AMLL Player。

`version.channel` 为上述通道值；`amll-player` 版本的 `apiVersion` 固定为 `2`，artifact 后缀为 `.js`。

### 插件公开接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/store/catalog.json` | 插件目录 JSON（active 插件中已通过审核且已上架的 semver 最高版本）；支持 `If-None-Match`（ETag）返回 `304`，`Cache-Control: no-cache`；`entry` 按通道为 `artifacts/<sha256>.zip` 或 `artifacts/<sha256>.js` |
| `GET /api/v1/store/plugins` | 插件列表：`page`、`page_size`（默认 20，仓库层钳制）、`q`、`channel`（`trusted-js` / `theme` / `amll-player`，多个可用英文逗号分隔，如 `trusted-js,theme`；留空返回全部）、`sort`（`recent` 默认 / `downloads` / `name`） |
| `GET /api/v1/store/plugins/:key` | 插件详情（`OptionalAuth`，登录后返回 `myScore`） |
| `GET /api/v1/store/plugins/:key/icon` | 插件图标 |
| `GET /api/v1/store/plugins/:key/comments` | 评论列表（`page` / `page_size`），返回 `{ items, total, page, pageSize }` |
| `POST /api/v1/store/plugins/:key/comments` | 发表评论（登录）；body `{ content }` |
| `POST /api/v1/store/plugins/:key/ratings` | 评分（登录）；body `{ score }`（1–5 整数），返回 `{ rating, myScore }` |
| `GET /api/v1/store/stats` | 商店统计 |
| `GET /api/v1/store/artifacts/:file` | 下载插件包：`<sha256>.zip`（Tool）或 `<sha256>.js`（AMLL Player），`Content-Type` 分别为 `application/zip` / `application/javascript; charset=utf-8`；带 ETag，不限流，下载计数异步累加 |

按商店类型筛选示例：

- Tool 插件：`GET /api/v1/store/plugins?channel=trusted-js,theme`
- AMLL Player 插件：`GET /api/v1/store/plugins?channel=amll-player`

[[api:hubStorePlugins]]

列表响应 `data`：`{ items, total, page, pageSize }`，每项包含 `plugin`、`version`、`versions[]`、`iconUrl?`、`rating: { score, count, distribution }`。

[[api:hubStorePlugin]]

[[api:hubStoreCatalog]]

### 插件包格式

- **Tool 插件（ZIP）**：根目录 `manifest.json` 为描述对象，包含 `packageVersion: 0` 与 `manifest` 对象；`manifest.kind` 为 `function`（`runtime: trusted-js`，入口与资源按固定目录布局放在 `assets/`、`resources/`）或 `theme`（`themeApiVersion: 0`、`runtime: none`，声明 `tokens`、可选样式与资源）。`id`、`name`、`version` 为必填，`version` 需为 semver；`manifest.icon` 需为 PNG data URL，会被提取为商店图标并从存储的 manifest 中移除。
- **AMLL Player 插件（单文件 `.js`）**：UTF-8 文本，文件头逐行 `// @key value`（遇到第一条非元数据行停止解析），必需 `id`、`version`、`icon`：
  - `id`：字母或数字开头，只含字母、数字、`.`、`_`、`-`，最长 100 字符；
  - `version`：semver，最长 64 字符；
  - `icon`：非空字符串（PNG/JPEG/WebP data URL 会提取为商店图标；远程 URL 或 SVG 等可保留为扩展元数据用于校验，但不会生成商店图标）；
  - 可选 `name` / `name:<locale>`（如 `name:zh-CN`、`name:en-US`，展示名按 `name` → `name:zh-CN` → `name:en-US` → 其他 `name:<locale>` → `id` 推导，`// @name undefined` 视为未填写）、`description[:<locale>]`、`dependency`（可重复，多值折叠为数组）等；
  - 文件头之后需有非空脚本主体；仅做 UTF-8、元数据、semver 与结构校验，不做完整 JS 语法解析。

### 插件发布者接口（登录）

Web 端入口为创作中心的「插件投稿」（`/creator?tab=plugins`）：先选择「Tool 插件」或「AMLL Player 插件」类型，再上传对应文件。

`POST /api/v1/store/submissions/validate`、`POST /api/v1/store/submissions`、`GET /api/v1/store/submissions`、`GET /api/v1/store/submissions/:id`、`PUT /api/v1/store/submissions/:id`、`GET /api/v1/store/submissions/:id/artifact`、`GET /api/v1/store/my/plugins`、`GET /api/v1/store/my/plugins/:key`、`PUT /api/v1/store/my/plugins/:key`、`POST /api/v1/store/my/plugins/:key/unlist`、`POST /api/v1/store/my/plugins/:key/versions/:id/rollback`。

`validate` 会自动识别上传文件类型并在响应 `kind` 返回 `trusted-js` / `theme` / `amll-player`；`submissions` 支持 ZIP 与 AMLL Player 单文件 `.js`（可携带 `target_plugin_key` 为已有插件追加版本），提交后进入审核队列。

### 插件审核与管理接口

- 审核员及以上：`GET /api/v1/store/review/queue`、`GET /api/v1/store/review/plugins/:key`、`GET /api/v1/store/review/:id`、`POST /api/v1/store/review/:id/decision`。
- 管理员：`POST /api/v1/store/admin/versions/:id/listing`、`DELETE /api/v1/store/admin/versions/:id`、`GET /api/v1/store/admin/plugins`、`GET /api/v1/store/admin/plugins/:id`、`DELETE /api/v1/store/admin/plugins/:id`、`POST /api/v1/store/admin/plugins/:id/status`、`GET /api/v1/store/admin/audit`、`GET /api/v1/store/admin/stats`。

---

## 用户

### 用户公开接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/users/search` | 搜索用户；参数 `q`、`limit`（1–50，默认 20）；返回 `{ items, total, limit, hasMore }` |
| `GET /api/v1/users/roles?names=a,b` | 批量查询管理员 / 审核员标识；返回 `{ roles: { [name]: { isAdmin, isReviewer } } }` |
| `GET /api/v1/users/:name` | 公开用户主页 |
| `GET /api/v1/users/:name/submissions` | 用户投稿列表；参数 `page`、`limit`、`status`、`language`、`sort`；返回 `{ total, items }` |
| `GET /api/v1/users/:name/github-lyrics` | 用户绑定的 GitHub 账号在曲库中的投稿歌词 |
| `GET /api/v1/users/:name/feed` | 用户动态（歌词 / 每日推荐 / 搜索 IP / 请愿 / 占位 / 插件）；参数 `type`、`status`、`language`、`sort`、`page`、`limit` |
| `GET /api/v1/users/:name/highlights` | 用户精选 |
| `GET /api/v1/users/:name/activity?year=` | 公开活动统计 |

[[api:hubUsersSearch]]

[[api:hubUserProfile]]

`UserSearchItem` 字段：`name`、`displayName`、`avatar`、`bio`、`approvedCount`、`createdTime?`、`isAdmin?`、`isReviewer?`。

`PublicUserProfile` 字段：`name`、`displayName`、`avatar`、`createdTime?`、`bio`、`bannerKey`、`birthday`（`YYYY-MM-DD` 或 `null`）、`gender`、`isSelf`、`stats`（按投稿状态计数，访客只含 `approved`）、`isAdmin?`、`isReviewer?`、`githubLogin?`。

### 我的资料与偏好（登录）

| 方法与路径 | 说明 |
| --- | --- |
| `PUT /api/v1/users/me/profile` | 更新主页资料；body `{ bio, birthday, gender }` |
| `POST /api/v1/users/me/banner` | 上传主页横幅（multipart 字段 `file`） |
| `POST /api/v1/users/:name` 相关 | 公开主页接口在携带 Token 时按本人视角返回数据 |
| `GET /api/v1/users/me/preferences` | 获取个性化配置（AMLL 样式 / 编辑器背景） |
| `PUT /api/v1/users/me/preferences` | 更新个性化配置 |
| `POST /api/v1/users/me/preferences/editor-background` | 上传投稿编辑器背景 |
| `DELETE /api/v1/users/me/preferences/editor-background` | 删除编辑器背景 |
| `GET /api/v1/users/me/activity` | 个人活动统计 |
| `POST /api/v1/user/github/binding`、`DELETE /api/v1/user/github/binding` | 完成绑定 / 解绑 GitHub |
| `GET /api/v1/migration/github/status`、`/migrated`、`POST /start`、`GET /tasks/:id`、`POST /tasks/:id/retry` | GitHub 投稿数据迁移 |
$api_doc_6$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW()),
('api-hub-docs-auth',
  '文档与认证',
  'api',
  'published',
  70,
  $api_doc_7$本站的文档、认证与审核管理接口（`/api/v1/*`）。

除特别注明外，成功响应统一为 `{"code":200,"message":"success","data":...}`，失败为 `{"code":<状态码>,"message":"<错误说明>"}`；需要登录的接口使用 `Authorization: Bearer <token>`。通用鉴权、限流与错误码见 [API 概览](/docs/api-overview)。

## 文档

本站文档系统存储 Markdown 文档并自动渲染为 `/docs/:slug` 页面。

### 公开文档列表

[[api:hubDocs]]

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `group` | `string` | — | 分组：`lyrics`（歌词库）/ `api`（AMLL Hub API） |
| `q` | `string` | — | 按标题或 slug 搜索 |
| `page` | `number` | `1` | 页码（**不传 `page` 时会自动聚合全部已发布文档，最多 1000 条**） |
| `pageSize` | `number` | 不传 `page` 时 100 | 每页条数，最大 50 |

响应 `data`：`{ items, total, page, pageSize }`。文档对象字段：`id`、`slug`、`title`、`group`、`status`（`draft` / `published`）、`sortOrder`、`content`、`createdBy`、`updatedBy`、`createdByInfo`、`updatedByInfo`、`publishedAt?`、`createdAt`、`updatedAt`。

### 文档精简导航

[[api:hubDocNav]]

返回全部已发布文档的精简导航（不分页，最多 1000 条）：`{ items: [{ id, slug, title, group, updatedBy, updatedAt }] }`。

### 公开文档详情

[[api:hubDocDetail]]

- 公开仅返回 `published` 文档；草稿只有审核员 / 管理员（`OptionalAuth` 且 `canEdit=true`）可见，其余返回 `404`。
- 响应 `data`：`{ document, canEdit, revisionCount }`。

### 文档管理接口

需要审核员及以上权限：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/v1/manage/docs` | 管理列表；参数 `status`、`group`、`q`、`page`、`pageSize` |
| `POST /api/v1/manage/docs` | 新建文档；body `{ slug, title, group, status, sortOrder, content, note }` |
| `PUT /api/v1/manage/docs/:id` | 更新文档（部分更新，未传字段保持原值）；`note` 写入版本备注 |
| `DELETE /api/v1/manage/docs/:id` | 软删除文档 |
| `POST /api/v1/manage/docs/upload` | 上传 `.md` 文件创建 / 覆盖文档（multipart，正文上限 1 MiB） |
| `POST /api/v1/manage/docs/images` | 上传文档图片（multipart，上限 5 MiB），返回 `{ key }` |
| `GET /api/v1/manage/docs/:id/revisions` | 版本列表 |
| `GET /api/v1/manage/docs/:id/revisions/:revId` | 指定版本内容 |
| `POST /api/v1/manage/docs/:id/revisions/:revId/rollback` | 回滚到指定版本 |

`slug` 需满足 `^[a-z0-9]+(?:-[a-z0-9]+)*-- 数据库初始化脚本（已合并原 002~016 全部迁移，全新数据库直接执行本文件即可）
BEGIN;

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 社区搜索使用 ILIKE '%kw%'，需要 trigram 扩展建立 GIN 索引
CREATE EXTENSION IF NOT EXISTS pg_trgm;

--  歌曲主表
CREATE TABLE songs (
    id                       BIGSERIAL PRIMARY KEY,
    music_name               JSONB NOT NULL DEFAULT '[]',
    album                    JSONB NOT NULL DEFAULT '[]',
    isrc                     TEXT,
    raw_lyric_file           VARCHAR(255) NOT NULL UNIQUE,
    minio_path               VARCHAR(500) NOT NULL,
    lyric_text               TEXT,
    ttml_author_github       VARCHAR(50),
    ttml_author_github_login VARCHAR(100),
    word_count               INT NOT NULL DEFAULT 0,
    line_count               INT NOT NULL DEFAULT 0,
    is_deleted               BOOLEAN NOT NULL DEFAULT FALSE,
    commit_timestamp         BIGINT,
    commit_time              TIMESTAMPTZ,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_songs_music_name      ON songs USING GIN(music_name);
CREATE INDEX idx_songs_album           ON songs USING GIN(album);
CREATE INDEX idx_songs_commit_timestamp ON songs(commit_timestamp DESC);
CREATE INDEX idx_songs_commit_time     ON songs(commit_time DESC);

CREATE TRIGGER trg_songs_updated_at
    BEFORE UPDATE ON songs
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  艺术家表
CREATE TABLE artists (
    id          BIGSERIAL PRIMARY KEY,
    name        VARCHAR(255) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_artists_name ON artists(name);

--  歌曲-艺术家关联表
CREATE TABLE song_artists (
    id          BIGSERIAL PRIMARY KEY,
    song_id     BIGINT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    artist_id   BIGINT NOT NULL REFERENCES artists(id) ON DELETE CASCADE
);

CREATE INDEX idx_song_artists_song_artist ON song_artists(song_id, artist_id);

--  平台 ID 映射表
CREATE TABLE platform_mappings (
    id          BIGSERIAL PRIMARY KEY,
    song_id     BIGINT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    platform    VARCHAR(50) NOT NULL,
    platform_id VARCHAR(100) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 同一首歌内不允许重复映射；不同歌曲（历史版本）可以共享同一个平台 ID
CREATE UNIQUE INDEX uq_platform_mappings_song_platform_id
    ON platform_mappings(song_id, platform, platform_id);
COMMENT ON INDEX uq_platform_mappings_song_platform_id IS '同一歌曲内平台 ID 唯一；不同版本可共享（历史版本关联依赖）';

-- 反向查找：按平台 ID 找歌曲（历史版本 BFS / 批量接口）
CREATE INDEX idx_pm_platform_id ON platform_mappings(platform, platform_id);

--  同步状态表
CREATE TABLE sync_state (
    key   VARCHAR(50) PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT INTO sync_state (key, value) VALUES ('last_synced_commit', '');
INSERT INTO sync_state (key, value) VALUES ('last_synced_at', '');

--  同步历史表
CREATE TABLE sync_history (
    id              BIGSERIAL PRIMARY KEY,
    started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ,
    previous_commit VARCHAR(40),
    target_commit   VARCHAR(40) NOT NULL,
    status          VARCHAR(20) NOT NULL,
    added_count     INT NOT NULL DEFAULT 0,
    updated_count   INT NOT NULL DEFAULT 0,
    deleted_count   INT NOT NULL DEFAULT 0,
    error_message   TEXT,
    triggered_by    VARCHAR(20) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_history_time ON sync_history(started_at DESC);

--  同步进度表
CREATE TABLE sync_progress (
    id              BIGSERIAL PRIMARY KEY,
    sync_history_id BIGINT NOT NULL REFERENCES sync_history(id) ON DELETE CASCADE,
    total           INT NOT NULL DEFAULT 0,
    downloaded      INT NOT NULL DEFAULT 0,
    failed          INT NOT NULL DEFAULT 0,
    current_file    VARCHAR(255),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sync_progress_history ON sync_progress(sync_history_id);

--  无歌曲记录表

CREATE TABLE not_found_requests (
    id               BIGSERIAL PRIMARY KEY,
    platform         VARCHAR(20) NOT NULL,
    platform_id      VARCHAR(100) NOT NULL,
    song_name        VARCHAR(255),
    request_count    INT NOT NULL DEFAULT 1,
    first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    daily_requests   JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_request_ip VARCHAR(50),
    category         VARCHAR(20) NOT NULL DEFAULT 'unknown',
    artists          VARCHAR(500),
    cover            VARCHAR(500),
    album            VARCHAR(255),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, platform_id)
);

COMMENT ON TABLE not_found_requests IS '无歌词记录表';
COMMENT ON COLUMN not_found_requests.category IS 'pure_music/cloud_music 白名单保留，not_found 每周清空';
COMMENT ON COLUMN not_found_requests.artists IS '歌手名';
COMMENT ON COLUMN not_found_requests.cover IS '封面 URL';
COMMENT ON COLUMN not_found_requests.album IS '专辑名';

-- 009：UNIQUE(platform, platform_id) 已自带索引，不再建重复的单列组合索引
CREATE INDEX idx_not_found_count       ON not_found_requests(request_count DESC);
CREATE INDEX idx_not_found_category    ON not_found_requests(category);
CREATE INDEX idx_not_found_last_seen   ON not_found_requests(last_seen_at DESC);

CREATE TRIGGER trg_not_found_updated_at
    BEFORE UPDATE ON not_found_requests
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  无歌词请求的每日 IP 明细
--  用于「同一 IP 当天只计一次」与按日聚合，替代 daily_requests JSONB 的写入；
--  旧 JSONB 列保留只读，每周清零任务会清空本表。
CREATE TABLE not_found_request_daily (
    id          BIGSERIAL PRIMARY KEY,
    platform    VARCHAR(20)  NOT NULL,
    platform_id VARCHAR(100) NOT NULL,
    day         DATE         NOT NULL DEFAULT CURRENT_DATE,
    ip          VARCHAR(50)  NOT NULL,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (platform, platform_id, day, ip)
);

CREATE INDEX idx_nfrd_day ON not_found_request_daily(day);

--  纯音乐白名单表
CREATE TABLE pure_music_whitelist (
    id           BIGSERIAL PRIMARY KEY,
    platform     VARCHAR(20) NOT NULL,
    platform_id  VARCHAR(100) NOT NULL,
    song_name    VARCHAR(255),
    reason       VARCHAR(255),
    detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    detected_by  VARCHAR(50),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, platform_id)
);

-- 009：UNIQUE(platform, platform_id) 已自带索引，无需重复创建

--  云盘音乐白名单表
CREATE TABLE cloud_music_whitelist (
    id           BIGSERIAL PRIMARY KEY,
    platform     VARCHAR(20) NOT NULL,
    platform_id  VARCHAR(100) NOT NULL,
    song_name    VARCHAR(255),
    reason       VARCHAR(255),
    detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    detected_by  VARCHAR(50),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(platform, platform_id)
);

-- 009：UNIQUE(platform, platform_id) 已自带索引，无需重复创建

--  投稿主表
CREATE TABLE submissions (
    id                    BIGSERIAL PRIMARY KEY,
    title                 VARCHAR(200)  NOT NULL DEFAULT '',
    artist                VARCHAR(200)  NOT NULL DEFAULT '',
    album                 VARCHAR(200)  NOT NULL DEFAULT '',
    ncm_id                VARCHAR(50)   NOT NULL DEFAULT '',
    qq_id                 VARCHAR(50)   NOT NULL DEFAULT '',
    am_id                 VARCHAR(50)   NOT NULL DEFAULT '',
    spotify_id            VARCHAR(50)   NOT NULL DEFAULT '',
    file_name             VARCHAR(255)  NOT NULL DEFAULT '',
    notes                 VARCHAR(2000) NOT NULL DEFAULT '',
    tags                  JSONB         NOT NULL DEFAULT '[]'::jsonb,
    metadata              JSONB         NOT NULL DEFAULT '{}'::jsonb,
    language              VARCHAR(10)   NOT NULL DEFAULT 'others',
    --  languages：多选语言数组（jsonb）。元素可以是内置代码（zh/en/ja/ko），
    --             也可以是用户自定义的语言名（如「粤语」）；
    --             language 列继续保留存数组第一项作为主语言，按 language 筛选行为不变。
    languages             JSONB         NOT NULL DEFAULT '[]'::jsonb,
    --  is_unrearranged：投稿文件为未经重排的原始歌词。
    --     元数据仍照常从 TTML 解析（标题/歌手/专辑/平台 ID），只是不采用重排结果、
    --     不以格式校验作为提交门槛；unrearranged_reason 强制必填。
    is_unrearranged       BOOLEAN       NOT NULL DEFAULT FALSE,
    unrearranged_reason   VARCHAR(500)  NOT NULL DEFAULT '',
    --  submission_type：投稿类型。new=新歌词提交；revision=修正已有歌词
    --     （以曲库现有歌词为基线，提交时生成差异快照）。
    submission_type       VARCHAR(20)   NOT NULL DEFAULT 'new',
    --  target_song_id / target_raw_lyric_file：修正投稿指向的曲库歌曲与原歌词文件，仅 revision 有值。
    target_song_id        BIGINT,
    target_raw_lyric_file VARCHAR(255)  NOT NULL DEFAULT '',
    --  diff_snapshot：修正投稿提交时由前端内置 diff 工具生成的差异快照
    --     （统计/行级明细/元数据变更/目标歌曲），详情页直接读取渲染。
    diff_snapshot         JSONB         NOT NULL DEFAULT '{}'::jsonb,
    status                VARCHAR(20)   NOT NULL DEFAULT 'pending',
    --  is_first_submission：提交时投稿人名下还没有任何 approved 投稿则置 TRUE，
    --     即「首篇通过之前提交的每一篇都算首次」（可同时存在多篇）。
    --     一经写入不再变动：后续通过/被拒/关闭都不回改，历史数据也不回填。
    is_first_submission   BOOLEAN       NOT NULL DEFAULT FALSE,
    submitter             VARCHAR(100)  NOT NULL,
    submitter_info        JSONB         NOT NULL DEFAULT '{}'::jsonb,
    provider              VARCHAR(20)   NOT NULL DEFAULT 'casdoor',
    created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    file_updated_at       TIMESTAMPTZ,
    revision_requested_at TIMESTAMPTZ,
    closed_at             TIMESTAMPTZ,
    closed_by             VARCHAR(100),
    closed_by_info        JSONB,
    reviewer              VARCHAR(100),
    --  reviewer_info：当前/最近一位审核员的信息（username/displayName/avatar），
    --      审核占用（reviewing）时写入，供详情页与审核中心展示“谁在审核”。
    reviewer_info         JSONB,
    reviewed_at           TIMESTAMPTZ,
    review_comment        TEXT,
    --  review_lease_at：审核占用心跳时间。reviewing 状态下由审核员详情页定时刷新，
    --      超过租约时长（默认 3 分钟）未刷新视为已离开，由后台任务回退为 pending。
    review_lease_at       TIMESTAMPTZ,
    revision_file_key     VARCHAR(500)  NOT NULL DEFAULT '',
    revision_metadata     JSONB         NOT NULL DEFAULT '{}'::jsonb,
    revision_ttml         TEXT,
    revision_at           TIMESTAMPTZ,
    revision_reviewer     VARCHAR(100),
    revision_reviewer_info JSONB,
    -- 当前选中的歌词文件版本（submission_file_versions.id）；为空时回退到 file_name 指向的待审核对象
    current_file_version_id BIGINT
);

COMMENT ON COLUMN submissions.status IS
    '投稿状态：draft/pending/reviewing/revised/need_revision/missing_audio/approved/rejected/closed。revised 表示审核员已提交修订版，等待投稿者确认';
COMMENT ON COLUMN submissions.revision_file_key IS
    '审核员修订版 TTML 的对象存储 key；为空表示本次审核未上传修订文件';
COMMENT ON COLUMN submissions.revision_ttml IS
    '审核员修订版 TTML 原文，用于详情页对比展示与导出';
COMMENT ON COLUMN submissions.revision_metadata IS
    '审核员修正后的 TTML metadata（snake_case 序列化格式）';
COMMENT ON COLUMN submissions.review_lease_at IS
    '审核占用心跳时间；reviewing 状态下由审核员详情页定时刷新，超时未刷新由后台任务回退为 pending';
COMMENT ON COLUMN submissions.reviewer_info IS
    '审核员信息（username/displayName/avatar），审核占用或审核结论时写入';
COMMENT ON COLUMN submissions.is_first_submission IS
    '是否为「首篇通过审核之前」提交的投稿；提交时判定，事后不回改，历史数据不回填';
COMMENT ON COLUMN submissions.submission_type IS
    '投稿类型：new=新歌词提交，revision=修正已有歌词';
COMMENT ON COLUMN submissions.target_song_id IS
    '修正投稿指向的曲库歌曲 id（songs.id），仅 revision 有值';
COMMENT ON COLUMN submissions.target_raw_lyric_file IS
    '修正投稿指向的原歌词文件名（raw-lyrics 目录），仅 revision 有值';
COMMENT ON COLUMN submissions.diff_snapshot IS
    '修正投稿提交时的差异快照（统计/行级明细/元数据变更/目标歌曲），由前端内置 diff 工具生成';

CREATE INDEX idx_submissions_submitter       ON submissions(submitter);
CREATE INDEX idx_submissions_status          ON submissions(status);
CREATE INDEX idx_submissions_language        ON submissions(language);
CREATE INDEX idx_submissions_submission_type ON submissions(submission_type);
-- 多选语言筛选用 GIN 索引
CREATE INDEX idx_submissions_languages       ON submissions USING GIN (languages);
CREATE INDEX idx_submissions_created         ON submissions(created_at DESC);
CREATE INDEX idx_submissions_status_created  ON submissions(status, created_at DESC);
--  公开主页投稿列表：按用户 + 状态 + 时间倒序
CREATE INDEX idx_submissions_submitter_status_created ON submissions(submitter, status, created_at DESC);
CREATE INDEX idx_submissions_search ON submissions
    USING gin (to_tsvector('simple',
        coalesce(title,'') || ' ' ||
        coalesce(artist,'') || ' ' ||
        coalesce(album,'') || ' ' ||
        coalesce(submitter,'')));
CREATE INDEX idx_submissions_revision_at ON submissions(revision_at DESC)
    WHERE revision_file_key <> '';

-- 社区搜索 trigram 索引（配合 pg_trgm，避免 ILIKE '%kw%' 全表扫描）
CREATE INDEX idx_submissions_title_trgm     ON submissions USING GIN (title gin_trgm_ops);
CREATE INDEX idx_submissions_artist_trgm    ON submissions USING GIN (artist gin_trgm_ops);
CREATE INDEX idx_submissions_album_trgm     ON submissions USING GIN (album gin_trgm_ops);
CREATE INDEX idx_submissions_submitter_trgm ON submissions USING GIN (submitter gin_trgm_ops);

CREATE TRIGGER trg_submissions_updated_at
    BEFORE UPDATE ON submissions
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  音频附件表（支持单个投稿关联多个音频，无 submission_id 唯一约束）
CREATE TABLE submission_audios (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    file_name       VARCHAR(255) NOT NULL,
    cover_url       VARCHAR(500),
    title           VARCHAR(200) NOT NULL DEFAULT '',
    artist          VARCHAR(200) NOT NULL DEFAULT '',
    album           VARCHAR(200) NOT NULL DEFAULT '',
    platform        VARCHAR(50)  NOT NULL DEFAULT '',
    platform_id     VARCHAR(100) NOT NULL DEFAULT '',
    uploaded_by     VARCHAR(100) NOT NULL,
    uploaded_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

--  审核历史表
CREATE TABLE submission_review_history (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    reviewer        VARCHAR(100) NOT NULL,
    reviewer_info   JSONB NOT NULL,
    status          VARCHAR(20)  NOT NULL,
    comment         TEXT NOT NULL DEFAULT '',
    reviewed_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_review_history_submission ON submission_review_history(submission_id, reviewed_at DESC);

CREATE TABLE review_reports (
    id             BIGSERIAL PRIMARY KEY,
    submission_id  BIGINT       NOT NULL CONSTRAINT fk_review_reports_submission
                   REFERENCES submissions(id) ON DELETE CASCADE,
    reviewer       VARCHAR(100) NOT NULL,
    reviewer_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    action         VARCHAR(20)  NOT NULL,
    has_revision   BOOLEAN      NOT NULL DEFAULT FALSE,
    report_md      TEXT         NOT NULL DEFAULT '',
    structured     JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_review_reports_submission ON review_reports(submission_id, created_at DESC);
CREATE INDEX idx_review_reports_reviewer   ON review_reports(reviewer, created_at DESC);

--  歌词文件更新历史表（独立于审核历史）
CREATE TABLE submission_file_history (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    uploader        VARCHAR(100) NOT NULL,
    uploader_info   JSONB NOT NULL,
    file_name       VARCHAR(255) NOT NULL,
    uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_file_history_submission ON submission_file_history(submission_id, uploaded_at DESC);

--  普通评论表
CREATE TABLE submission_comments (
    id              BIGSERIAL PRIMARY KEY,
    submission_id   BIGINT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    author          JSONB NOT NULL,
    content         TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_comments_submission ON submission_comments(submission_id, created_at);

--  审核员名单表
CREATE TABLE reviewers (
    username        VARCHAR(100) PRIMARY KEY,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_reviewers_updated_at
    BEFORE UPDATE ON reviewers
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  超级管理员名单（手动维护）：可在前端审核员管理页面对审核员名单进行增删
CREATE TABLE admins (
    username        VARCHAR(100) PRIMARY KEY,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_admins_updated_at
    BEFORE UPDATE ON admins
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  搜索IP显示投稿表（新投稿默认待审核，审核通过后才公开展示）
CREATE TABLE search_ip_submissions (
    id             BIGSERIAL PRIMARY KEY,
    title          VARCHAR(200) NOT NULL DEFAULT '',
    data           JSONB NOT NULL,
    image_keys     JSONB NOT NULL DEFAULT '{}',
    submitter      VARCHAR(100) NOT NULL,
    submitter_info JSONB NOT NULL DEFAULT '{}',
    status         VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_search_ip_submissions_status ON search_ip_submissions(status);

--  每日推荐投稿表
CREATE TABLE daily_recommendations (
    id BIGSERIAL PRIMARY KEY,
    date DATE NOT NULL UNIQUE,
    song_name VARCHAR(200) NOT NULL DEFAULT '',
    artist VARCHAR(200) NOT NULL DEFAULT '',
    cover_key VARCHAR(500) NOT NULL DEFAULT '',
    ncm_id VARCHAR(50) NOT NULL DEFAULT '',
    qq_id VARCHAR(50) NOT NULL DEFAULT '',
    comment TEXT NOT NULL DEFAULT '',
    submitter VARCHAR(100) NOT NULL,
    submitter_info JSONB NOT NULL DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'approved',
    like_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_daily_recommendations_status ON daily_recommendations(status);
CREATE INDEX idx_daily_recommendations_date ON daily_recommendations(date);

--  每日推荐点赞表（UNIQUE 约束保证一人一赞，点赞数以本表统计为准）
CREATE TABLE daily_recommendation_likes (
    id BIGSERIAL PRIMARY KEY,
    recommendation_id BIGINT NOT NULL REFERENCES daily_recommendations(id) ON DELETE CASCADE,
    username VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_daily_rec_like UNIQUE (recommendation_id, username)
);

CREATE INDEX idx_daily_rec_likes_rec ON daily_recommendation_likes(recommendation_id);

--  歌词请愿表（全站公开浏览、登录后可发起/支持/评论；同一平台 ID 的请愿会合并到已有记录）
CREATE TABLE lyric_requests (
    id               BIGSERIAL PRIMARY KEY,
    song_name        VARCHAR(255) NOT NULL,
    artist           VARCHAR(255) NOT NULL,
    album            VARCHAR(255) NOT NULL DEFAULT '',
    -- 平台 ID：找不到或没有时统一存 '0'
    ncm_id           VARCHAR(50)  NOT NULL DEFAULT '0',
    qq_id            VARCHAR(50)  NOT NULL DEFAULT '0',
    spotify_id       VARCHAR(100) NOT NULL DEFAULT '0',
    apple_music_id   VARCHAR(100) NOT NULL DEFAULT '0',
    -- 该歌曲在 Apple Music 上有逐词歌词
    has_apple_ttml   BOOLEAN      NOT NULL DEFAULT FALSE,
    -- 其他备注（可确认的其他信息）
    extra_info       TEXT         NOT NULL DEFAULT '',
    -- 备注（补充说明）
    note             TEXT         NOT NULL DEFAULT '',
    -- pending 待处理 / completed 已完成
    status           VARCHAR(20)  NOT NULL DEFAULT 'pending',
    requester_name   VARCHAR(100) NOT NULL,
    requester_info   JSONB        NOT NULL DEFAULT '{}'::jsonb,
    -- 支持数（发起人默认算一次支持）
    support_count    INT          NOT NULL DEFAULT 0,
    -- 合并的请愿提交次数（同一首歌被重复发起时累加）
    request_count    INT          NOT NULL DEFAULT 1,
    completed_at     TIMESTAMPTZ,
    merged_into_id   BIGINT CONSTRAINT fk_lyric_requests_merged_into
                     REFERENCES lyric_requests(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_requests                IS '歌词请愿';
COMMENT ON COLUMN lyric_requests.status         IS 'pending 待处理 / completed 已完成';
COMMENT ON COLUMN lyric_requests.support_count  IS '支持数，发起人自动算一次';
COMMENT ON COLUMN lyric_requests.request_count  IS '被发起请愿的次数（平台 ID 命中时合并累加）';
COMMENT ON COLUMN lyric_requests.merged_into_id IS '被合并到的目标请愿 ID；非空表示本条已隐藏';

CREATE INDEX idx_lyric_requests_merged_into
    ON lyric_requests(merged_into_id)
    WHERE merged_into_id IS NOT NULL;

-- 平台 ID 去重查询（只索引有效 ID，'0' 不参与）
CREATE INDEX idx_lyric_requests_ncm
    ON lyric_requests(ncm_id) WHERE ncm_id <> '0';
CREATE INDEX idx_lyric_requests_qq
    ON lyric_requests(qq_id) WHERE qq_id <> '0';
CREATE INDEX idx_lyric_requests_spotify
    ON lyric_requests(spotify_id) WHERE spotify_id <> '0';
CREATE INDEX idx_lyric_requests_apple
    ON lyric_requests(apple_music_id) WHERE apple_music_id <> '0';

CREATE INDEX idx_lyric_requests_status      ON lyric_requests(status);
CREATE INDEX idx_lyric_requests_support     ON lyric_requests(support_count DESC, created_at DESC);
CREATE INDEX idx_lyric_requests_created     ON lyric_requests(created_at DESC);
CREATE INDEX idx_lyric_requests_requester   ON lyric_requests(requester_name, created_at DESC);

-- 社区搜索 trigram 索引（配合 pg_trgm，避免 ILIKE '%kw%' 全表扫描）
CREATE INDEX idx_requests_song_trgm      ON lyric_requests USING GIN (song_name gin_trgm_ops);
CREATE INDEX idx_requests_artist_trgm    ON lyric_requests USING GIN (artist gin_trgm_ops);
CREATE INDEX idx_requests_album_trgm     ON lyric_requests USING GIN (album gin_trgm_ops);
CREATE INDEX idx_requests_requester_trgm ON lyric_requests USING GIN (requester_name gin_trgm_ops);

CREATE TRIGGER trg_lyric_requests_updated_at
    BEFORE UPDATE ON lyric_requests
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  请愿支持记录（一人一条，取消即删）
CREATE TABLE lyric_request_supports (
    id         BIGSERIAL PRIMARY KEY,
    request_id BIGINT       NOT NULL REFERENCES lyric_requests(id) ON DELETE CASCADE,
    user_name  VARCHAR(100) NOT NULL,
    user_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE(request_id, user_name)
);

COMMENT ON TABLE lyric_request_supports IS '歌词请愿支持记录';

CREATE INDEX idx_lyric_request_supports_request ON lyric_request_supports(request_id, created_at DESC);
CREATE INDEX idx_lyric_request_supports_user    ON lyric_request_supports(user_name);

--  请愿评论
CREATE TABLE lyric_request_comments (
    id         BIGSERIAL PRIMARY KEY,
    request_id BIGINT       NOT NULL REFERENCES lyric_requests(id) ON DELETE CASCADE,
    user_name  VARCHAR(100) NOT NULL,
    user_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    content    TEXT         NOT NULL,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_request_comments IS '歌词请愿评论';

CREATE INDEX idx_lyric_request_comments_request ON lyric_request_comments(request_id, created_at);

--  投稿与歌词请愿关联（一个投稿可关联多个请愿，不同平台 ID 可能命中不同人发起的请愿）
CREATE TABLE submission_petition_links (
    id                BIGSERIAL PRIMARY KEY,
    submission_id     BIGINT      NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    request_id        BIGINT      NOT NULL REFERENCES lyric_requests(id) ON DELETE CASCADE,
    linked_by         VARCHAR(100) NOT NULL,
    -- 关联邮件 / 完成邮件是否已发送（幂等，避免重试重复发信）
    link_notified     BOOLEAN     NOT NULL DEFAULT FALSE,
    complete_notified BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(submission_id, request_id)
);

COMMENT ON TABLE submission_petition_links IS '投稿与歌词请愿的关联';

CREATE INDEX idx_sp_links_submission ON submission_petition_links(submission_id);
CREATE INDEX idx_sp_links_request    ON submission_petition_links(request_id);

--  最新收录歌曲快照表（每次同步后记录，最多9首）
CREATE TABLE latest_songs (
    id BIGSERIAL PRIMARY KEY,
    sync_history_id BIGINT NOT NULL,
    song_id BIGINT NOT NULL,
    ncm_id VARCHAR(100),
    qq_id VARCHAR(100) NOT NULL DEFAULT '',
    title VARCHAR(500) NOT NULL DEFAULT '',
    artist VARCHAR(500) NOT NULL DEFAULT '',
    cover_url VARCHAR(1000) NOT NULL DEFAULT '',
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_latest_songs_sync ON latest_songs(sync_history_id);

--  消息中心 / 通知表
--  注意：项目没有 users 表，用户身份来自 Casdoor JWT（claims.name），
--  因此 username 不建外键，与 submissions.submitter / reviewers.username 同域。
CREATE TABLE notifications (
    id            BIGSERIAL PRIMARY KEY,
    username      VARCHAR(100)  NOT NULL,
    type          VARCHAR(20)   NOT NULL DEFAULT 'system',
    title         VARCHAR(200)  NOT NULL DEFAULT '',
    content       TEXT          NOT NULL DEFAULT '',
    is_read       BOOLEAN       NOT NULL DEFAULT FALSE,
    action_path   VARCHAR(500),
    action_label  VARCHAR(100),
    created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    read_at       TIMESTAMPTZ,
    result        VARCHAR(20)   NOT NULL DEFAULT ''
);

COMMENT ON TABLE  notifications IS '站内消息/通知中心';
COMMENT ON COLUMN notifications.username IS '接收者用户名，对应 JWT claims.name';
COMMENT ON COLUMN notifications.type IS 'system / review / submission / comment';
COMMENT ON COLUMN notifications.action_path IS '前端跳转路径，如 /review/detail?id=123';
COMMENT ON COLUMN notifications.action_label IS '跳转按钮文案，如 查看投稿';
COMMENT ON COLUMN notifications.result IS
    '审核结果细分：approved / rejected / need_revision / missing_audio / closed（仅 type=review 有值）';

--  主查询：某人消息按时间倒序分页
CREATE INDEX idx_notifications_user_created ON notifications (username, created_at DESC);
--  按类型筛选（/messages 页 Tabs）
CREATE INDEX idx_notifications_user_type ON notifications (username, type, created_at DESC);
--  未读计数：部分索引，只索引未读行，体积小
CREATE INDEX idx_notifications_user_unread ON notifications (username) WHERE is_read = FALSE;
--  运维清理
CREATE INDEX idx_notifications_created ON notifications (created_at DESC);

ALTER TABLE notifications
    ADD CONSTRAINT ck_notifications_type
    CHECK (type IN ('system', 'review', 'submission', 'comment'));

--  系统公告：每次发布留一条记录，同时保存邮件发送结果
--  收件人范围与站内信一致（投稿者 ∪ 审核员），不给 users 建外键：项目没有 users 表
CREATE TABLE announcements (
    id               BIGSERIAL    PRIMARY KEY,
    title            VARCHAR(200) NOT NULL,
    content          TEXT         NOT NULL,
    action_path      VARCHAR(500) NOT NULL DEFAULT '',
    action_label     VARCHAR(100) NOT NULL DEFAULT '',
    sender           VARCHAR(100) NOT NULL,
    mail_enabled     BOOLEAN      NOT NULL DEFAULT FALSE,
    audience_count   INTEGER      NOT NULL DEFAULT 0,
    mail_sent        INTEGER      NOT NULL DEFAULT 0,
    mail_failed      INTEGER      NOT NULL DEFAULT 0,
    mail_skipped     INTEGER      NOT NULL DEFAULT 0,
    mail_status      VARCHAR(20)  NOT NULL DEFAULT 'none',
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    mail_finished_at TIMESTAMPTZ
);

COMMENT ON TABLE  announcements                 IS '系统公告发布记录（站内信 + 可选邮件）';
COMMENT ON COLUMN announcements.sender          IS '发布人用户名，对应 JWT claims.name';
COMMENT ON COLUMN announcements.action_path     IS '站内信跳转路径，空串表示不跳转';
COMMENT ON COLUMN announcements.mail_enabled    IS '本次发布是否勾选了发送邮件';
COMMENT ON COLUMN announcements.audience_count  IS '站内信入队时的收件人总数';
COMMENT ON COLUMN announcements.mail_status     IS 'none 未发邮件 / sending 发送中 / done 已完成';
COMMENT ON COLUMN announcements.mail_sent       IS '邮件发送成功数';
COMMENT ON COLUMN announcements.mail_failed     IS '邮件发送失败数';
COMMENT ON COLUMN announcements.mail_skipped    IS '跳过数：Casdoor 查不到邮箱的用户';

--  历史列表按时间倒序
CREATE INDEX idx_announcements_created ON announcements (created_at DESC);

ALTER TABLE announcements
    ADD CONSTRAINT ck_announcements_mail_status
    CHECK (mail_status IN ('none', 'sending', 'done'));

--  用户公开主页扩展资料表
--  项目没有 users 表，username 对应 Casdoor name / JWT claims.name，不建外键；
--  只存 Casdoor 里没有的展示字段（签名 / 背景图 / 生日 / 性别）。
CREATE TABLE user_profiles (
    username   VARCHAR(100) PRIMARY KEY,
    bio        VARCHAR(200) NOT NULL DEFAULT '',
    banner_key VARCHAR(500) NOT NULL DEFAULT '',
    birthday   DATE,
    gender     VARCHAR(16)  NOT NULL DEFAULT 'unknown',
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  user_profiles            IS '用户公开主页扩展资料（Casdoor 之外的本地字段）';
COMMENT ON COLUMN user_profiles.username   IS 'Casdoor username / JWT claims.name';
COMMENT ON COLUMN user_profiles.banner_key IS 'MinIO 对象 key，前缀 profile-banner/；空串表示未设置';
COMMENT ON COLUMN user_profiles.birthday   IS '生日，DATE 无时区；NULL 表示未填写';
COMMENT ON COLUMN user_profiles.gender     IS 'male / female / other / unknown';

-- gender 用 varchar + CHECK，不用 PG enum：后续加值只需改约束，回滚也更简单
ALTER TABLE user_profiles
    ADD CONSTRAINT ck_user_profiles_gender
    CHECK (gender IN ('male', 'female', 'other', 'unknown'));

CREATE TRIGGER trg_user_profiles_updated_at
    BEFORE UPDATE ON user_profiles
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  GitHub 绑定表：一个站点用户（JWT claims.name）最多绑定一个 GitHub 账号
CREATE TABLE user_github_bindings (
    id            BIGSERIAL PRIMARY KEY,
    username      VARCHAR(100) NOT NULL,
    github_id     BIGINT       NOT NULL,
    github_login  VARCHAR(100) NOT NULL,
    github_email  VARCHAR(255),
    github_avatar VARCHAR(500),
    bound_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 一个站点用户只能绑定一个 GitHub
CREATE UNIQUE INDEX uq_user_github_bindings_username ON user_github_bindings(username);
-- 一个 GitHub 账号只能绑定一个站点用户
CREATE UNIQUE INDEX uq_user_github_bindings_github_id ON user_github_bindings(github_id);

CREATE TRIGGER trg_user_github_bindings_updated_at
    BEFORE UPDATE ON user_github_bindings
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  已迁移 PR 记录表：全局去重核心，任何用户迁移时命中 pr_number 即跳过
CREATE TABLE github_migrated_prs (
    id            BIGSERIAL PRIMARY KEY,
    pr_number     INT          NOT NULL,
    username      VARCHAR(100) NOT NULL,
    submission_id BIGINT,
    -- 迁移写入时记录 PR 状态，关闭阶段据此过滤，不必再逐条 get_pr
    state         VARCHAR(20)  NOT NULL DEFAULT 'open',
    migrated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 全局唯一：同一 PR 只迁移一次
CREATE UNIQUE INDEX uq_github_migrated_prs_number ON github_migrated_prs(pr_number);
CREATE INDEX idx_github_migrated_prs_username ON github_migrated_prs(username);
CREATE INDEX idx_github_migrated_prs_state ON github_migrated_prs(state);

COMMENT ON COLUMN github_migrated_prs.state IS 'PR 状态 open/closed：迁移写入时记录，关闭阶段据此过滤';

--  迁移任务与进度表
CREATE TABLE github_migration_tasks (
    id              BIGSERIAL PRIMARY KEY,
    username        VARCHAR(100) NOT NULL,
    github_login    VARCHAR(100) NOT NULL,
    status          VARCHAR(20)  NOT NULL DEFAULT 'pending',
    total_prs       INT          NOT NULL DEFAULT 0,
    processed_prs   INT          NOT NULL DEFAULT 0,
    created_count   INT          NOT NULL DEFAULT 0,
    skipped_count   INT          NOT NULL DEFAULT 0,
    failed_count    INT          NOT NULL DEFAULT 0,
    cursor          VARCHAR(64),
    error           TEXT,
    close_pr_status VARCHAR(20)  NOT NULL DEFAULT 'pending',
    closed_pr_count INT          NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    completed_at    TIMESTAMPTZ
);

COMMENT ON COLUMN github_migration_tasks.status IS 'pending/running/completed/failed';
COMMENT ON COLUMN github_migration_tasks.close_pr_status IS 'pending/running/completed/failed';
COMMENT ON COLUMN github_migration_tasks.cursor IS '断点游标（GraphQL endCursor），重试时从此继续';

CREATE INDEX idx_github_migration_tasks_user ON github_migration_tasks(username, created_at DESC);
CREATE INDEX idx_github_migration_tasks_status ON github_migration_tasks(status);

-- 把「同一用户只能有一个进行中任务」落到数据库，Go 侧捕获 23505
-- 返回 ErrMigrationInProgress，比先 SELECT 再 INSERT 的乐观判断可靠。
CREATE UNIQUE INDEX uq_migration_active_per_user
    ON github_migration_tasks(username)
    WHERE status IN ('pending', 'running');

COMMENT ON INDEX uq_migration_active_per_user
    IS '同一用户同时只允许一个 pending/running 迁移任务';

CREATE TRIGGER trg_github_migration_tasks_updated_at
    BEFORE UPDATE ON github_migration_tasks
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件主表
CREATE TABLE plugins (
    id              BIGSERIAL PRIMARY KEY,
    plugin_key      VARCHAR(100) NOT NULL UNIQUE,
    name            VARCHAR(128) NOT NULL,
    summary         VARCHAR(512) NOT NULL DEFAULT '',
    description_md  TEXT NOT NULL DEFAULT '',
    author          VARCHAR(256) NOT NULL DEFAULT '',
    homepage        VARCHAR(500) NOT NULL DEFAULT '',
    repo_url        VARCHAR(500) NOT NULL DEFAULT '',
    license         VARCHAR(128) NOT NULL DEFAULT '',
    tags            JSONB NOT NULL DEFAULT '[]'::jsonb,
    icon_key        VARCHAR(500) NOT NULL DEFAULT '',
    owner_username  VARCHAR(100) NOT NULL DEFAULT '',
    status          VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugins_status ON plugins(status);
CREATE INDEX idx_plugins_owner ON plugins(owner_username);

CREATE TRIGGER trg_plugins_updated_at
    BEFORE UPDATE ON plugins
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件版本表
--  同一插件允许重复版本号与重复插件包：更新插件时始终追加新的历史记录，
--  因此 (plugin_id, version) 与 sha256 均不建唯一约束。
CREATE TABLE plugin_versions (
    id              BIGSERIAL PRIMARY KEY,
    -- 版本是插件的从属数据，删插件时级联删除，避免「有版本就永远删不掉」
    plugin_id       BIGINT NOT NULL CONSTRAINT fk_plugin_versions_plugin
                    REFERENCES plugins(id) ON DELETE CASCADE,
    version         VARCHAR(64) NOT NULL,
    channel         VARCHAR(20) NOT NULL,
    api_version     INT NOT NULL DEFAULT 0,
    min_app_version VARCHAR(64) NOT NULL DEFAULT '',
    platforms       JSONB NOT NULL DEFAULT '[]'::jsonb,
    entry           VARCHAR(512) NOT NULL,
    artifact_key    VARCHAR(500) NOT NULL,
    sha256          CHAR(64) NOT NULL,
    size_bytes      BIGINT NOT NULL,
    manifest        JSONB NOT NULL DEFAULT '{}'::jsonb,
    readme_md       TEXT NOT NULL DEFAULT '',
    changelog_md    TEXT NOT NULL DEFAULT '',
    review_status   VARCHAR(20) NOT NULL DEFAULT 'pending',
    listing_status  VARCHAR(20) NOT NULL DEFAULT 'unlisted',
    submitted_by    VARCHAR(100) NOT NULL,
    submitter_info  JSONB NOT NULL DEFAULT '{}'::jsonb,
    reviewer        VARCHAR(100) NOT NULL DEFAULT '',
    reviewer_info   JSONB NOT NULL DEFAULT '{}'::jsonb,
    review_comment  TEXT NOT NULL DEFAULT '',
    download_count  BIGINT NOT NULL DEFAULT 0,
    submitted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at     TIMESTAMPTZ,
    listed_at       TIMESTAMPTZ,
    yanked_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON CONSTRAINT fk_plugin_versions_plugin ON plugin_versions
    IS '版本随插件删除';

CREATE INDEX idx_plugin_versions_sha ON plugin_versions(sha256);
CREATE INDEX idx_plugin_versions_plugin ON plugin_versions(plugin_id, version);
CREATE INDEX idx_plugin_versions_catalog ON plugin_versions(review_status, listing_status);
CREATE INDEX idx_plugin_versions_pending ON plugin_versions(review_status, submitted_at);

CREATE TRIGGER trg_plugin_versions_updated_at
    BEFORE UPDATE ON plugin_versions
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

--  插件审核历史
CREATE TABLE plugin_review_history (
    id            BIGSERIAL PRIMARY KEY,
    version_id    BIGINT NOT NULL REFERENCES plugin_versions(id) ON DELETE CASCADE,
    reviewer      VARCHAR(100) NOT NULL,
    reviewer_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    action        VARCHAR(20) NOT NULL,
    comment       TEXT NOT NULL DEFAULT '',
    reviewed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugin_review_history_version
    ON plugin_review_history(version_id, reviewed_at DESC);

--  插件管理操作审计
CREATE TABLE plugin_audit_logs (
    id            BIGSERIAL PRIMARY KEY,
    operator      VARCHAR(100) NOT NULL,
    operator_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    action        VARCHAR(50) NOT NULL,
    target_type   VARCHAR(20) NOT NULL,
    target_id     BIGINT NOT NULL,
    reason        TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugin_audit_target
    ON plugin_audit_logs(target_type, target_id, created_at DESC);

--  插件评论表（对齐 submission_comments 的结构）
CREATE TABLE plugin_comments (
    id          BIGSERIAL PRIMARY KEY,
    plugin_key  VARCHAR(100) NOT NULL REFERENCES plugins(plugin_key) ON DELETE CASCADE,
    author      JSONB NOT NULL DEFAULT '{}'::jsonb,
    content     TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_plugin_comments_plugin ON plugin_comments(plugin_key, created_at);

--  插件评分表：每个用户对每个插件只保留一条评分，重复评价视为修改
CREATE TABLE plugin_ratings (
    id          BIGSERIAL PRIMARY KEY,
    plugin_key  VARCHAR(100) NOT NULL REFERENCES plugins(plugin_key) ON DELETE CASCADE,
    username    VARCHAR(100) NOT NULL,
    score       SMALLINT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_plugin_ratings_score CHECK (score BETWEEN 1 AND 5),
    UNIQUE (plugin_key, username)
);

CREATE INDEX idx_plugin_ratings_plugin ON plugin_ratings(plugin_key);

CREATE TRIGGER trg_plugin_ratings_updated_at
    BEFORE UPDATE ON plugin_ratings
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();
    
CREATE TABLE documents (
    id              BIGSERIAL PRIMARY KEY,
    -- slug 唯一性由下面的部分唯一索引表达；软删掉的行不再占用 slug
    slug            VARCHAR(100) NOT NULL,
    title           VARCHAR(200) NOT NULL,
    group_name      VARCHAR(20)  NOT NULL DEFAULT 'lyrics',
    status          VARCHAR(20)  NOT NULL DEFAULT 'draft',
    sort_order      INT          NOT NULL DEFAULT 0,
    content         TEXT         NOT NULL DEFAULT '',
    created_by      VARCHAR(100) NOT NULL DEFAULT '',
    updated_by      VARCHAR(100) NOT NULL DEFAULT '',
    created_by_info JSONB        NOT NULL DEFAULT '{}'::jsonb,
    updated_by_info JSONB        NOT NULL DEFAULT '{}'::jsonb,
    published_at    TIMESTAMPTZ,
    -- 软删除 + 操作人，所有读路径统一带 deleted_at IS NULL
    deleted_at      TIMESTAMPTZ,
    deleted_by      VARCHAR(100) NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 只对未删除行约束 slug 与列表查询
CREATE UNIQUE INDEX ux_documents_slug_active
    ON documents(slug)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_documents_active_group_status
    ON documents(group_name, status, sort_order, id)
    WHERE deleted_at IS NULL;

COMMENT ON COLUMN documents.deleted_at IS '软删除时间；非空表示已从列表与站点移除，历史版本仍保留';
COMMENT ON COLUMN documents.deleted_by IS '删除操作人的 Casdoor 用户名（系统无数值用户主键）';

CREATE TRIGGER trg_documents_updated_at
    BEFORE UPDATE ON documents
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE documents IS 'Markdown 文档';
COMMENT ON COLUMN documents.group_name IS '分组：lyrics（歌词库）/ api（AMLL Hub API）';
COMMENT ON COLUMN documents.status IS '状态：draft/published';

-- 版本快照：只保存标题与正文，组织字段不回滚
CREATE TABLE document_revisions (
    id          BIGSERIAL PRIMARY KEY,
    document_id BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    title       VARCHAR(200) NOT NULL,
    content     TEXT NOT NULL,
    note        VARCHAR(300) NOT NULL DEFAULT '',
    author      VARCHAR(100) NOT NULL DEFAULT '',
    author_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_document_revisions_doc ON document_revisions(document_id, id DESC);

COMMENT ON TABLE document_revisions IS '文档版本快照';
CREATE TABLE song_groups (
    song_id     BIGINT PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    group_id    BIGINT      NOT NULL,
    is_head     BOOLEAN     NOT NULL DEFAULT FALSE,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_song_groups_group ON song_groups(group_id);
-- 部分索引：查「每组代表版本」时只扫 head 行
CREATE INDEX idx_song_groups_head ON song_groups(group_id) WHERE is_head;

COMMENT ON TABLE  song_groups             IS '歌曲文件的分组合并结果，由 Worker 同步后全量重算';
COMMENT ON COLUMN song_groups.group_id    IS '组内最小 song_id，作为规范组 ID，稳定不变';
COMMENT ON COLUMN song_groups.is_head     IS '是否为组内代表版本（commit_timestamp 最大）';
COMMENT ON COLUMN song_groups.computed_at IS '该行最近一次被分组重算写入的时间';

-- ----------------------------------------------------------------------------
-- 审核员招募
-- ----------------------------------------------------------------------------
-- 招募表保存完整表单快照和到日的起止时间。
CREATE TABLE reviewer_recruitments (
    id UUID PRIMARY KEY,
    form_data JSONB NOT NULL,
    starts_on DATE NOT NULL,
    ends_on DATE,
    ended_on DATE,
    target_members INT NOT NULL DEFAULT 0 CHECK (target_members >= 0),
    completed_count INT NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_by VARCHAR(100) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_reviewer_recruitments_active ON reviewer_recruitments ((status)) WHERE status = 'active';

CREATE TABLE reviewer_recruitment_members (
    id BIGSERIAL PRIMARY KEY,
    recruitment_id UUID NOT NULL REFERENCES reviewer_recruitments(id) ON DELETE CASCADE,
    username VARCHAR(100) NOT NULL,
    user_info JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- 每篇的文件版本、接受者集合、累计修改意见、加试与通过标记均随报名删除。
    progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(recruitment_id, username)
);
CREATE INDEX idx_reviewer_recruitment_members_username ON reviewer_recruitment_members(username);

-- ----------------------------------------------------------------------------
-- 投稿歌词文件版本
-- ----------------------------------------------------------------------------
-- 投稿歌词文件版本表：每次用户上传/编辑器保存/审核员修订都新增一条记录，
-- 历史文件永久保留，审核通过/不通过/关闭不再移动或删除对象存储文件。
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
CREATE INDEX idx_file_versions_file_name ON submission_file_versions(file_name);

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

COMMENT ON COLUMN submissions.current_file_version_id IS
    '当前选中的歌词文件版本（submission_file_versions.id）；为空时回退到 file_name 指向的待审核对象';

-- 公开主页 GitHub 歌词需要按文件名批量判断是否已存在站内投稿/文件版本记录（原 008_github_lyrics_filter_index）
CREATE INDEX idx_submissions_file_name ON submissions (file_name);

-- 审核看板按时间窗口聚合审核历史（原 007_review_history_index）
CREATE INDEX idx_review_history_reviewed
    ON submission_review_history (reviewed_at DESC, reviewer);

-- ----------------------------------------------------------------------------
-- 歌词制作占位
-- ----------------------------------------------------------------------------
-- 歌词制作占位：创建者发布一组待制作歌词的歌曲（仅需歌名 + 歌手，可自定义标题），
-- 其他用户投稿歌词时可绑定其中条目；审核通过后自动标记条目完成，
-- 全部条目都有通过审核的投稿后占位自动关闭。
CREATE TABLE lyric_placeholders (
    id           BIGSERIAL PRIMARY KEY,
    -- 自定义标题；创建时留空会自动使用第一首歌名
    title        VARCHAR(255) NOT NULL,
    note         TEXT         NOT NULL DEFAULT '',
    -- open 进行中 / closed 已关闭
    status       VARCHAR(20)  NOT NULL DEFAULT 'open',
    -- '' 未关闭 / auto 全部完成自动关闭 / manual 创建者手动关闭
    close_reason VARCHAR(20)  NOT NULL DEFAULT '',
    owner_name   VARCHAR(100) NOT NULL,
    owner_info   JSONB        NOT NULL DEFAULT '{}'::jsonb,
    -- 条目总数 / 已有通过投稿的条目数（冗余计数，关联或审核变化时重算）
    item_count   INT          NOT NULL DEFAULT 0,
    done_count   INT          NOT NULL DEFAULT 0,
    closed_at    TIMESTAMPTZ,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_placeholders              IS '歌词制作占位';
COMMENT ON COLUMN lyric_placeholders.title        IS '自定义标题，留空时由首条歌曲名生成';
COMMENT ON COLUMN lyric_placeholders.status       IS 'open 进行中 / closed 已关闭';
COMMENT ON COLUMN lyric_placeholders.close_reason IS 'auto 全部条目完成自动关闭 / manual 创建者手动关闭';
COMMENT ON COLUMN lyric_placeholders.item_count   IS '条目总数';
COMMENT ON COLUMN lyric_placeholders.done_count   IS '已有通过审核投稿的条目数';

CREATE INDEX idx_lyric_placeholders_status  ON lyric_placeholders(status, created_at DESC);
CREATE INDEX idx_lyric_placeholders_created ON lyric_placeholders(created_at DESC);
CREATE INDEX idx_lyric_placeholders_owner   ON lyric_placeholders(owner_name, created_at DESC);

CREATE TRIGGER trg_lyric_placeholders_updated_at
    BEFORE UPDATE ON lyric_placeholders
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

-- 占位条目（一条占位可包含多首歌曲）
CREATE TABLE lyric_placeholder_items (
    id             BIGSERIAL PRIMARY KEY,
    placeholder_id BIGINT       NOT NULL REFERENCES lyric_placeholders(id) ON DELETE CASCADE,
    song_name      VARCHAR(255) NOT NULL,
    artist         VARCHAR(255) NOT NULL,
    -- 展示顺序，从 0 开始
    position       INT          NOT NULL DEFAULT 0,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_placeholder_items IS '歌词制作占位条目';

CREATE INDEX idx_lyric_placeholder_items_placeholder ON lyric_placeholder_items(placeholder_id, position);
CREATE INDEX idx_lyric_placeholder_items_song_name   ON lyric_placeholder_items(song_name);

-- 投稿与占位条目关联（一个投稿可绑定多个条目；同一条目可被多条投稿绑定）
CREATE TABLE submission_placeholder_links (
    id                  BIGSERIAL PRIMARY KEY,
    submission_id       BIGINT       NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    placeholder_item_id BIGINT       NOT NULL REFERENCES lyric_placeholder_items(id) ON DELETE CASCADE,
    -- 冗余的占位 ID：审核状态变化时按占位聚合重算，避免每次多一层 join
    placeholder_id      BIGINT       NOT NULL REFERENCES lyric_placeholders(id) ON DELETE CASCADE,
    linked_by           VARCHAR(100) NOT NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE(submission_id, placeholder_item_id)
);

COMMENT ON TABLE submission_placeholder_links IS '投稿与歌词制作占位条目的关联';

CREATE INDEX idx_sp_ph_links_submission  ON submission_placeholder_links(submission_id);
CREATE INDEX idx_sp_ph_links_placeholder ON submission_placeholder_links(placeholder_id, placeholder_item_id);

-- 歌词制作占位评论
CREATE TABLE lyric_placeholder_comments (
    id             BIGSERIAL PRIMARY KEY,
    placeholder_id BIGINT       NOT NULL REFERENCES lyric_placeholders(id) ON DELETE CASCADE,
    user_name      VARCHAR(100) NOT NULL,
    user_info      JSONB        NOT NULL DEFAULT '{}'::jsonb,
    content        TEXT         NOT NULL,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_placeholder_comments IS '歌词制作占位评论';

CREATE INDEX idx_lyric_placeholder_comments_placeholder
    ON lyric_placeholder_comments(placeholder_id, created_at);

-- 歌词请愿 / 占位的操作事件（用于时间线补齐无法从业务数据推导的操作，例如编辑）
CREATE TABLE lyric_activity_events (
    id          BIGSERIAL PRIMARY KEY,
    -- request 歌词请愿 / placeholder 歌词制作占位
    target_type VARCHAR(20)  NOT NULL,
    target_id   BIGINT       NOT NULL,
    -- edited 编辑等显式操作；created 等仍由业务数据合成
    event_type  VARCHAR(30)  NOT NULL,
    actor_name  VARCHAR(100) NOT NULL,
    actor_info  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE lyric_activity_events IS '歌词请愿 / 占位时间线操作事件';

CREATE INDEX idx_lyric_activity_target
    ON lyric_activity_events(target_type, target_id, created_at);

-- 社区搜索 trigram 索引（pg_trgm 扩展已在文件开头创建）
CREATE INDEX idx_placeholders_title_trgm       ON lyric_placeholders USING GIN (title gin_trgm_ops);
CREATE INDEX idx_placeholders_note_trgm        ON lyric_placeholders USING GIN (note gin_trgm_ops);
CREATE INDEX idx_placeholder_items_song_trgm   ON lyric_placeholder_items USING GIN (song_name gin_trgm_ops);
CREATE INDEX idx_placeholder_items_artist_trgm ON lyric_placeholder_items USING GIN (artist gin_trgm_ops);

-- ----------------------------------------------------------------------------
-- 用户个性化配置
-- ----------------------------------------------------------------------------
-- 只存本站自有配置，用户身份主键沿用 Casdoor 的 username（不做外键）。
CREATE TABLE user_preferences (
    username   VARCHAR(100) PRIMARY KEY,
    data       JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  user_preferences       IS '用户个性化配置（AMLL 样式 / 编辑器背景）';
COMMENT ON COLUMN user_preferences.data  IS '偏好 JSON：{ amll: {...}, editor: {...} }';

CREATE TRIGGER trg_user_preferences_updated_at
    BEFORE UPDATE ON user_preferences
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at_column();

-- ----------------------------------------------------------------------------
-- AMLL TTML API 兼容
-- ----------------------------------------------------------------------------
-- 歌词 ID 由文件名经 FNV-1a 64 位哈希后截断到 53 位（JavaScript 安全整数范围）。
-- 算法与上游 amll-dev/amll-ttml-api 的 LyricId::from_filename 完全一致。
CREATE OR REPLACE FUNCTION amll_lyric_id(file_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
    hash_value NUMERIC := 14695981039346656037; -- FNV-1a offset basis: 0xcbf29ce484222325
    fnv_prime  NUMERIC := 1099511628211; -- FNV prime: 0x100000001b3
    hash_mod   NUMERIC := 18446744073709551616; -- 2^64
    id_mod     NUMERIC := 9007199254740992; -- 2^53
    raw_bytes  BYTEA;
    i          INT;
    b          INT;
    low        INT;
BEGIN
    IF file_name IS NULL THEN
        RETURN NULL;
    END IF;
    raw_bytes := convert_to(file_name, 'UTF8');
    IF octet_length(raw_bytes) = 0 THEN
        RETURN mod(hash_value, id_mod)::BIGINT;
    END IF;
    FOR i IN 0 .. octet_length(raw_bytes) - 1 LOOP
        b := get_byte(raw_bytes, i);
        low := (mod(hash_value, 256)::INT # b)::INT;
        hash_value := mod((hash_value - mod(hash_value, 256) + low) * fnv_prime, hash_mod);
    END LOOP;
    RETURN mod(hash_value, id_mod)::BIGINT;
END;
$$;

COMMENT ON FUNCTION amll_lyric_id(TEXT)
    IS 'AMLL TTML API 兼容的 53 位歌词 ID：文件名 FNV-1a 64 位哈希后截断';

CREATE INDEX idx_songs_lyric_id ON songs (amll_lyric_id(raw_lyric_file));

-- ----------------------------------------------------------------------------
-- 词库接口调用统计
-- ----------------------------------------------------------------------------
-- 词库相关接口调用按天聚合（长期保留）
CREATE TABLE api_call_daily_stats (
    day                DATE NOT NULL,
    endpoint           VARCHAR(120) NOT NULL,
    method             VARCHAR(10) NOT NULL,
    total_count        BIGINT NOT NULL DEFAULT 0,
    success_count      BIGINT NOT NULL DEFAULT 0,
    client_error_count BIGINT NOT NULL DEFAULT 0,
    server_error_count BIGINT NOT NULL DEFAULT 0,
    total_duration_ms  BIGINT NOT NULL DEFAULT 0,
    not_found_count    BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, endpoint, method)
);

CREATE INDEX idx_api_call_daily_stats_day ON api_call_daily_stats (day);

-- ----------------------------------------------------------------------------
-- 歌词播放量统计
-- ----------------------------------------------------------------------------
-- 按天聚合 + 总播放量：计数从功能上线后开始累积，不回溯历史；
-- 每日表永久保留用于日/周/月榜聚合，totals 表用于总榜与单曲播放量快速查询。
CREATE TABLE lyric_play_daily (
    group_id   BIGINT NOT NULL,
    day        DATE   NOT NULL,
    play_count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, day)
);

CREATE INDEX idx_lyric_play_daily_day
    ON lyric_play_daily (day, play_count DESC);

COMMENT ON TABLE  lyric_play_daily            IS '歌词播放量按天聚合（按歌曲分组 group_id 统计，永久保留）';
COMMENT ON COLUMN lyric_play_daily.group_id   IS '歌曲分组 ID（song_groups.group_id，组内最小 song_id；无分组时退化为 song_id）';
COMMENT ON COLUMN lyric_play_daily.play_count IS '当日有效播放次数（同一用户/设备每天每首最多计 3 次）';

CREATE TABLE lyric_play_totals (
    group_id   BIGINT PRIMARY KEY,
    play_count BIGINT      NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_play_totals            IS '歌词总播放量（所有天累计，用于总榜与单曲播放量展示）';
COMMENT ON COLUMN lyric_play_totals.play_count IS '累计有效播放次数';


，重复占用返回 `409`。文档正文渲染支持代码高亮、GitHub 风格告示块（`> [!NOTE]`）以及 `[[api:actionId]]` 调试按钮标记。

---

## 认证

### 账号密码登录

账号密码登录。

[[api:hubAuthLogin]]

请求体：`{ "username": "demo_user", "password": "..." }`。

成功响应 `data`：

```typescript
export interface LoginSuccess {
  token: string;
  user: {
    name: string;
    displayName: string;
    email: string;
    avatar: string;
    phone?: string;
    isReviewer?: boolean;
    isAdmin?: boolean;
  };
}
```

账号开启二次验证时 `data` 为：

```json
{
  "mfaRequired": true,
  "mfaChallengeId": "chg_xxx",
  "mfaMethods": [{ "mfaType": "app", "maskedDest": "***@example.com", "isPreferred": true }]
}
```

此时需携带 `mfaChallengeId` 调用 `POST /api/v1/auth/login/mfa`（body：`challengeId`、`mfaType`、`passcode` / `recoveryCode`）完成登录。

### 其他认证接口

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /api/v1/auth/login-code` | 公开 | 验证码登录；body `{ dest, code }` |
| `POST /api/v1/auth/login/mfa` | 公开 | 完成 MFA 二次验证 |
| `POST /api/v1/auth/login/mfa/send-code` | 公开 | 发送 MFA 验证码；body `{ challengeId, mfaType, captchaType?, captchaToken? }` |
| `POST /api/v1/auth/register` | 公开 | 注册（用户名、昵称、密码、手机号、邮箱及验证码等必填；支持一键注册票据） |
| `POST /api/v1/auth/send-code` | 公开 | 发送邮箱 / 短信验证码；body `{ dest, checkType?, method?, captchaType?, captchaToken? }` |
| `POST /api/v1/auth/check-user` | 公开 | 校验账号是否存在；body `{ dest, checkType?, method? }` |
| `POST /api/v1/auth/forgot-password` | 公开 | 重置密码；body `{ dest, code, newPassword }` |
| `GET /api/v1/auth/captcha` | 公开 | 获取人机验证配置 |
| `GET /api/v1/auth/oneclick/enabled`、`POST /auth/oneclick/*` | 公开 | 本机号码一键登录 |
| `POST /api/v1/auth/qrcode`、`GET /api/v1/auth/qrcode/status` | 公开 | 扫码登录票据与状态轮询 |
| `GET /api/v1/auth/github/login`、`POST /api/v1/auth/github/login-url`、`GET /api/v1/auth/github/callback` 等 | 公开 | GitHub OAuth 登录 |
| `GET /api/v1/auth/profile` | 登录 | 当前登录用户资料 |
| `PUT /api/v1/auth/profile` | 登录 | 更新账号资料 |
| `POST /api/v1/auth/change-password` | 登录 | 修改密码 |
| `GET /api/v1/auth/identity`、`POST /api/v1/auth/identity/code`、`POST /api/v1/auth/identity/verify` | 登录 | 实名 / 身份校验流程 |
| `POST /api/v1/auth/avatar` | 登录 | 上传头像（multipart） |
| `GET /api/v1/auth/mfa`、`POST /api/v1/auth/mfa/setup/start`、`/setup/send-code`、`/setup/complete`、`/disable`、`/preferred` | 登录 | MFA 管理 |
| `POST /api/v1/auth/security/revoke` | 登录 | 退出所有设备（递增会话版本，旧 JWT 立即失效） |
| `GET /api/v1/auth/security/devices`、`DELETE /api/v1/auth/security/devices/:deviceId` | 登录 | 登录设备管理 |
| `POST /api/v1/auth/qrcode/scanned`、`/confirm`、`/cancel` | 登录 | App 扫码确认 / 取消 |
| `GET /api/v1/auth/github/bind-url`、`POST /api/v1/auth/github/bind/*` | 登录 | GitHub 绑定流程 |

[[api:hubAuthProfile]]

---

## 审核与管理接口

以下接口不在公开文档中展开字段，调用前请确认账号具备对应角色：

| 路径前缀 | 权限要求 | 说明 |
| --- | --- | --- |
| `/api/v1/submissions/:id/review` 等审核动作 | 审核员 | 审核、标记审核中、心跳、释放占用、修订版 |
| `/api/v1/submissions/stats/reviewers` | 审核员或管理员 | 审核员统计 |
| `/api/v1/manage/*` | 审核员或管理员 | 公告、招募、文档管理 |
| `/api/v1/admin/*` | 管理员 | 审核员名单、请愿状态 |
| `/api/v1/store/review/*` | 审核员或管理员 | 插件审核 |
| `/api/v1/store/admin/*` | 管理员 | 插件管理、审计 |
| `/api/v1/reviewer-recruitment/*` | 视接口 | `GET /active` 公开；其余需登录 / 审核员 |
| `/api/v1/notifications/*` | 登录 | 消息中心（列表、未读数、已读、删除） |
| `/api/v1/search-ip/*` | 视接口 | 搜索 IP 投稿与审核（`/match`、图片读取公开；其余需登录，全量列表与审核需审核员） |
| `/api/v1/ncm/*`、`/api/v1/qm/*` | Bearer 或 `X-Service-Token` | 网易云 / QQ 音乐解析（内部服务与登录用户） |
| `/api/v1/index/*` | 公开 | 索引导出文件（不限流） |
| `/api/v1/uploads/file/*` | 公开 | 上传文件流（不限流） |
| `/api/v1/ws/*` | 公开 / 登录 | WebSocket：`/ws/viewers`、`/ws/notifications` |

---

## 错误码

| HTTP 状态码 / `code` | 场景 | 处理建议 |
| --- | --- | --- |
| `400` | 参数缺失、类型非法、取值越界 | 对照接口参数表检查 |
| `401` | 未登录或 Token 失效 | 重新登录并更新 `Authorization` |
| `403` | 无权限（非审核员 / 管理员） | 确认账号角色 |
| `404` | 资源不存在 | 检查 ID、slug 或查询条件 |
| `409` | 唯一约束冲突（如文档 slug 已占用） | 更换 slug |
| `413` | 上传文件过大 | 压缩或拆分文件 |
| `429` | 触发速率限制 | 按 `Retry-After` 退避重试 |
| `500` | 服务端内部错误 | 稍后重试 |
| `502` | 上游服务不可用 | 稍后重试 |
| `4001` | 人机验证未通过（认证接口） | 重新完成验证码后重试 |
| `4101`–`4106` | 一键登录 / 本机号码登录业务码 | 按返回的 `message` 处理，必要时回退其他登录方式 |

> `/api/v1/*` 分页与参数校验失败统一返回 `{ "code": 400, "message": "<中文错误说明>" }`。
$api_doc_7$,
  'system',
  'system',
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  '{"avatar": "", "username": "system", "displayName": "AMLL Hub 系统"}'::jsonb,
  NOW())
ON CONFLICT (slug) WHERE deleted_at IS NULL DO NOTHING;

COMMIT;
