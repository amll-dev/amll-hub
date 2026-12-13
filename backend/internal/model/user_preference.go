package model

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"time"
)

// AmllSpringParams 歌词弹簧动画参数。
type AmllSpringParams struct {
	// 质量
	Mass float64 `json:"mass"`
	// 阻力
	Damping float64 `json:"damping"`
	// 弹性
	Stiffness float64 `json:"stiffness"`
	// 强制软弹簧
	Soft bool `json:"soft"`
}

// AmllTitaniumOptions Titanium 背景渲染器专属选项。
type AmllTitaniumOptions struct {
	// 颗粒强度
	Grain float64 `json:"grain"`
	// 闪粉强度
	Sparkle float64 `json:"sparkle"`
	// 金属高光
	Sheen float64 `json:"sheen"`
	// 金属化程度
	Metalness float64 `json:"metalness"`
	// 换封面时锋线迁移时长（毫秒）
	CrestShiftMs int `json:"crestShiftMs"`
	// 抖动
	Dithering bool `json:"dithering"`
}

// AmllIsolationOptions Isolation 背景渲染器专属选项。
type AmllIsolationOptions struct {
	// 光波效果
	LightWave bool `json:"lightWave"`
	// 抖动
	Dithering bool `json:"dithering"`
}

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
	// 背景取色算法：auto / kmeans / octtree（仅 Isolation / Titanium 生效）
	PaletteAlgorithm string `json:"paletteAlgorithm"`
	// Titanium 渲染器专属选项
	Titanium AmllTitaniumOptions `json:"titanium"`
	// Isolation 渲染器专属选项
	Isolation AmllIsolationOptions `json:"isolation"`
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
	// 纵向滚动弹簧参数
	PosYSpring AmllSpringParams `json:"posYSpring"`
	// 缩放弹簧参数
	ScaleSpring AmllSpringParams `json:"scaleSpring"`
	// 逐词渐变宽度
	WordFadeWidth float64 `json:"wordFadeWidth"`
	// 显示翻译行
	ShowTranslation bool `json:"showTranslation"`
	// 显示音译行
	ShowRoman bool `json:"showRoman"`
	// 交换音译行与翻译行的位置
	SwapTransRoman bool `json:"swapTransRoman"`
	// 歌词翻译语言：空串表示未设置（播放时默认显示第一个翻译），auto 表示跟随系统
	TranslationLanguage string `json:"translationLanguage"`
	// 播放多语言翻译歌词时不再弹窗询问（默认 false，即每次都问）
	TranslationAskDisabled bool `json:"translationAskDisabled"`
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
			Renderer:         "mesh",
			FlowSpeed:        2,
			StaticMode:       false,
			FPS:              60,
			RenderScale:      1,
			SizePreset:       "medium",
			FontFamily:       "",
			FontWeight:       600,
			LetterSpacing:    "normal",
			EnableBlur:       true,
			EnableScale:      true,
			EnableSpring:     true,
			WordFadeWidth:    0.5,
			ShowTranslation:  true,
			ShowRoman:        true,
			SwapTransRoman:   false,
			PaletteAlgorithm: "auto",
			// 与 core 的 TitaniumRenderer.defaultOptions 一致
			Titanium: AmllTitaniumOptions{
				Grain:        0.7,
				Sparkle:      0.75,
				Sheen:        0.5,
				Metalness:    0.35,
				CrestShiftMs: 2000,
				Dithering:    true,
			},
			// 与 core 的 IsolationRenderer.defaultOptions 一致
			Isolation: AmllIsolationOptions{
				LightWave: false,
				Dithering: true,
			},
			// 与 LyricPlayerBase 构造函数的初始弹簧参数一致
			PosYSpring:  AmllSpringParams{Mass: 0.9, Damping: 15, Stiffness: 90, Soft: false},
			ScaleSpring: AmllSpringParams{Mass: 2, Damping: 25, Stiffness: 100, Soft: false},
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
