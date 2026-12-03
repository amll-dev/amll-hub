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
    revision_reviewer_info JSONB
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
