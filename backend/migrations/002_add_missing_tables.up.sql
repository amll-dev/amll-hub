BEGIN;

-- 词库接口调用统计
CREATE TABLE IF NOT EXISTS api_call_daily_stats (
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

CREATE INDEX IF NOT EXISTS idx_api_call_daily_stats_day ON api_call_daily_stats (day);

-- 歌词播放量按天聚合
CREATE TABLE IF NOT EXISTS lyric_play_daily (
    group_id   BIGINT NOT NULL,
    day        DATE   NOT NULL,
    play_count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, day)
);

CREATE INDEX IF NOT EXISTS idx_lyric_play_daily_day
    ON lyric_play_daily (day, play_count DESC);

COMMENT ON TABLE  lyric_play_daily            IS '歌词播放量按天聚合（按歌曲分组 group_id 统计，永久保留）';
COMMENT ON COLUMN lyric_play_daily.group_id   IS '歌曲分组 ID（song_groups.group_id，组内最小 song_id；无分组时退化为 song_id）';
COMMENT ON COLUMN lyric_play_daily.play_count IS '当日有效播放次数（同一用户/设备每天每首最多计 3 次）';

-- 歌词总播放量
CREATE TABLE IF NOT EXISTS lyric_play_totals (
    group_id   BIGINT PRIMARY KEY,
    play_count BIGINT      NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  lyric_play_totals            IS '歌词总播放量（所有天累计，用于总榜与单曲播放量展示）';
COMMENT ON COLUMN lyric_play_totals.play_count IS '累计有效播放次数';

-- 插件登录授权记录
CREATE TABLE IF NOT EXISTS plugin_authorizations (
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_plugin_authorizations_token_hash
    ON plugin_authorizations(token_hash);
CREATE INDEX IF NOT EXISTS idx_plugin_authorizations_user_active
    ON plugin_authorizations(user_id)
    WHERE revoked_at IS NULL;

COMMENT ON TABLE  plugin_authorizations            IS '外部插件（如 AMLL TTML Tool）设备码授权记录';
COMMENT ON COLUMN plugin_authorizations.scopes     IS '逗号分隔的授权权限 ID，如 profile:read,lyrics:search,lyrics:submit';
COMMENT ON COLUMN plugin_authorizations.token_hash IS '插件令牌的 SHA-256 十六进制摘要，不保存明文令牌';
COMMENT ON COLUMN plugin_authorizations.revoked_at IS '撤销时间；非空后该令牌立即失效';

COMMIT;
