--  歌词制作占位：创建者发布一组待制作歌词的歌曲（仅需歌名 + 歌手，可自定义标题），
--  其他用户投稿歌词时可绑定其中条目；审核通过后自动标记条目完成，
--  全部条目都有通过审核的投稿后占位自动关闭。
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

--  占位条目（一条占位可包含多首歌曲）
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

--  投稿与占位条目关联（一个投稿可绑定多个条目；同一条目可被多条投稿绑定）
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

--  歌词制作占位评论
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

--  歌词请愿 / 占位的操作事件（用于时间线补齐无法从业务数据推导的操作，例如编辑）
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

-- 社区搜索 trigram 索引：占位表在本迁移创建，索引必须放在这里
-- （pg_trgm 扩展已在 001_init.up.sql 中创建）
CREATE INDEX idx_placeholders_title_trgm       ON lyric_placeholders USING GIN (title gin_trgm_ops);
CREATE INDEX idx_placeholders_note_trgm        ON lyric_placeholders USING GIN (note gin_trgm_ops);
CREATE INDEX idx_placeholder_items_song_trgm   ON lyric_placeholder_items USING GIN (song_name gin_trgm_ops);
CREATE INDEX idx_placeholder_items_artist_trgm ON lyric_placeholder_items USING GIN (artist gin_trgm_ops);
