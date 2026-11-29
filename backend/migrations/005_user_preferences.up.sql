--  用户个性化配置：AMLL 歌词页样式（背景渲染器 / 歌词排版）与歌词编辑器背景。
--  只存本站自有配置，用户身份主键沿用 Casdoor 的 username（不做外键）。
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
