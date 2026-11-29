package model

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"time"
)

// AmllPreferences AMLL 歌词页个性化偏好。
//
// 字段与 @applemusic-like-lyrics/react-full 的配置 atom 一一对应，
// 渲染器标识使用 AMLL 自带的 BACKGROUND_RENDERERS：mesh / pixi / isolation / titanium。
type AmllPreferences struct {
	// 背景渲染器标识
	Renderer string `json:"renderer"`
	// 背景动画流动速度
	FlowSpeed float64 `json:"flowSpeed"`
	// 背景静态模式（固定流动状态）
	StaticMode bool `json:"staticMode"`
	// 背景最大渲染帧率
	FPS int `json:"fps"`
	// 背景渲染倍率
	RenderScale float64 `json:"renderScale"`
	// 歌词字号预设：tiny / extra-small / small / medium / large / extra-large / huge
	SizePreset string `json:"sizePreset"`
	// 歌词字体（CSS font-family）
	FontFamily string `json:"fontFamily"`
	// 歌词字重
	FontWeight int `json:"fontWeight"`
	// 歌词字间距（CSS letter-spacing）
	LetterSpacing string `json:"letterSpacing"`
	// 歌词行模糊效果
	EnableBlur bool `json:"enableBlur"`
	// 歌词行缩放效果
	EnableScale bool `json:"enableScale"`
	// 物理弹簧动画
	EnableSpring bool `json:"enableSpring"`
	// 逐词渐变宽度
	WordFadeWidth float64 `json:"wordFadeWidth"`
	// 显示翻译行
	ShowTranslation bool `json:"showTranslation"`
	// 显示音译行
	ShowRoman bool `json:"showRoman"`
	// 交换音译行与翻译行的位置
	SwapTransRoman bool `json:"swapTransRoman"`
}

// EditorPreferences 歌词编辑器自定义背景偏好。
type EditorPreferences struct {
	// MinIO 对象 key；空串表示未设置背景图
	BackgroundKey string `json:"backgroundKey"`
	// 背景图不透明度
	Opacity float64 `json:"opacity"`
	// 遮罩强度
	Mask float64 `json:"mask"`
	// 模糊半径（px）
	Blur float64 `json:"blur"`
	// 亮度倍率
	Brightness float64 `json:"brightness"`
}

// UserPreferences 用户个性化配置（user_preferences.data 列）。
type UserPreferences struct {
	AMLL   AmllPreferences   `json:"amll"`
	Editor EditorPreferences `json:"editor"`
}

// DefaultUserPreferences 首次使用时的默认偏好。
// 数值与 AMLL / 编辑器现有默认值保持一致，避免老用户升级后被强制改变观感。
func DefaultUserPreferences() UserPreferences {
	return UserPreferences{
		AMLL: AmllPreferences{
			Renderer:        "mesh",
			FlowSpeed:       2,
			StaticMode:      false,
			FPS:             60,
			RenderScale:     1,
			SizePreset:      "medium",
			FontFamily:      "",
			FontWeight:      600,
			LetterSpacing:   "normal",
			EnableBlur:      true,
			EnableScale:     true,
			EnableSpring:    true,
			WordFadeWidth:   0.5,
			ShowTranslation: true,
			ShowRoman:       true,
			SwapTransRoman:  false,
		},
		Editor: EditorPreferences{
			BackgroundKey: "",
			Opacity:       0.4,
			Mask:          0.2,
			Blur:          0,
			Brightness:    1,
		},
	}
}

// Scan 从 JSONB 列读取偏好。
// 先铺默认值再覆盖，保证旧数据缺字段时仍能拿到合理配置。
func (p *UserPreferences) Scan(value any) error {
	*p = DefaultUserPreferences()
	if value == nil {
		return nil
	}
	var bytes []byte
	switch v := value.(type) {
	case []byte:
		bytes = v
	case string:
		bytes = []byte(v)
	default:
		return errors.New("failed to scan UserPreferences")
	}
	if len(bytes) == 0 {
		return nil
	}
	// 数据损坏时按默认值展示，不让个性化页面整体报错
	_ = json.Unmarshal(bytes, p)
	return nil
}

// Value 写入 JSONB 列。
func (p UserPreferences) Value() (driver.Value, error) {
	return json.Marshal(p)
}

// GormDataType 列类型。
func (p UserPreferences) GormDataType() string {
	return "jsonb"
}

// UserPreference 个性化配置表。
type UserPreference struct {
	Username  string          `gorm:"column:username;primaryKey;type:varchar(100)" json:"username"`
	Data      UserPreferences `gorm:"column:data;type:jsonb;not null" json:"data"`
	CreatedAt time.Time       `gorm:"column:created_at" json:"createdAt"`
	UpdatedAt time.Time       `gorm:"column:updated_at" json:"updatedAt"`
}

// TableName 表名
func (UserPreference) TableName() string { return "user_preferences" }
