package service

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	logrus "github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// AMLL 背景渲染器白名单（与 react-full 的 BACKGROUND_RENDERERS 一致）
var amllBackgroundRenderers = map[string]bool{
	"mesh":      true,
	"pixi":      true,
	"isolation": true,
	"titanium":  true,
}

// AMLL 歌词字号预设白名单
var amllSizePresets = map[string]bool{
	"tiny":        true,
	"extra-small": true,
	"small":       true,
	"medium":      true,
	"large":       true,
	"extra-large": true,
	"huge":        true,
}

// AMLL 背景取色算法白名单（Isolation / Titanium 渲染器共用）
var amllPaletteAlgorithms = map[string]bool{
	"auto":    true,
	"kmeans":  true,
	"octtree": true,
}

// 文本字段长度上限（字符数）
const (
	maxFontFamilyLen    = 200
	maxLetterSpacingLen = 32
	maxLanguageTagLen   = 35
)

// 歌词翻译语言：空串（未设置）/ auto（跟随系统）/ BCP-47 标签
var translationLanguagePattern = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)

// UpdatePreferencesRequest 个性化配置局部更新：只替换请求里出现过的分组
type UpdatePreferencesRequest struct {
	AMLL   *model.AmllPreferences  `json:"amll"`
	Editor *EditorPreferencesPatch `json:"editor"`
}

// EditorPreferencesPatch 编辑器背景观感参数。
// 背景图 key 只能通过上传 / 删除接口修改，避免整份保存时误清空。
type EditorPreferencesPatch struct {
	Opacity    float64 `json:"opacity"`
	Mask       float64 `json:"mask"`
	Blur       float64 `json:"blur"`
	Brightness float64 `json:"brightness"`
}

// UserPreferenceService 用户个性化配置业务逻辑
type UserPreferenceService struct {
	prefs *repository.UserPreferenceRepo
	files *FileService
}

// NewUserPreferenceService 创建服务
func NewUserPreferenceService(prefs *repository.UserPreferenceRepo, files *FileService) *UserPreferenceService {
	return &UserPreferenceService{prefs: prefs, files: files}
}

// Get 读取用户偏好；从未保存过时返回默认值
func (s *UserPreferenceService) Get(ctx context.Context, username string) (*model.UserPreferences, error) {
	row, err := s.prefs.Get(ctx, username)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		data := model.DefaultUserPreferences()
		return &data, nil
	}
	if err != nil {
		return nil, err
	}
	data := row.Data
	return &data, nil
}

// Update 局部更新偏好并整份落库，返回更新后的完整配置
func (s *UserPreferenceService) Update(
	ctx context.Context, username string, req UpdatePreferencesRequest,
) (*model.UserPreferences, error) {
	// 先校验，避免拿到行锁之后才发现参数非法
	if req.AMLL != nil {
		fillUnsetAmllOptions(req.AMLL)
		if err := validateAmllPreferences(req.AMLL); err != nil {
			return nil, err
		}
	}
	if req.Editor != nil {
		if err := validateEditorPreferences(req.Editor); err != nil {
			return nil, err
		}
	}

	return s.prefs.Mutate(ctx, username, func(p *model.UserPreferences) error {
		if req.AMLL != nil {
			p.AMLL = *req.AMLL
		}
		if req.Editor != nil {
			p.Editor.Opacity = req.Editor.Opacity
			p.Editor.Mask = req.Editor.Mask
			p.Editor.Blur = req.Editor.Blur
			p.Editor.Brightness = req.Editor.Brightness
		}
		return nil
	})
}

// UploadEditorBackground 上传编辑器背景图并写回 key，返回更新后的完整配置
func (s *UserPreferenceService) UploadEditorBackground(
	ctx context.Context, username string, content []byte,
) (*model.UserPreferences, error) {
	ext := sniffImageExt(content)
	if ext == "" || isSVG(content) {
		return nil, ErrInvalidInput
	}
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp":
	default:
		return nil, ErrInvalidInput
	}

	// 先上传对象再改库，避免长时间的数据库行锁
	key, err := s.files.UploadUserBackground(ctx, username, content, ext)
	if err != nil {
		return nil, err
	}

	oldKey := ""
	prefs, err := s.prefs.Mutate(ctx, username, func(p *model.UserPreferences) error {
		oldKey = p.Editor.BackgroundKey
		p.Editor.BackgroundKey = key
		return nil
	})
	if err != nil {
		// 落库失败时删掉刚传的对象，避免产生孤儿
		if delErr := s.files.Delete(ctx, key); delErr != nil {
			logrus.WithError(delErr).Warn("cleanup user background after db failure failed")
		}
		return nil, err
	}

	if oldKey != "" && oldKey != key {
		if delErr := s.files.Delete(ctx, oldKey); delErr != nil {
			logrus.WithError(delErr).Warn("delete previous user background failed")
		}
	}
	return prefs, nil
}

// DeleteEditorBackground 清除编辑器背景图，返回更新后的完整配置
func (s *UserPreferenceService) DeleteEditorBackground(
	ctx context.Context, username string,
) (*model.UserPreferences, error) {
	oldKey := ""
	prefs, err := s.prefs.Mutate(ctx, username, func(p *model.UserPreferences) error {
		oldKey = p.Editor.BackgroundKey
		p.Editor.BackgroundKey = ""
		return nil
	})
	if err != nil {
		return nil, err
	}
	if oldKey != "" {
		if err := s.files.Delete(ctx, oldKey); err != nil {
			logrus.WithError(err).Warn("delete user background object failed")
		}
	}
	return prefs, nil
}

// ---------- helpers ----------

// fillUnsetAmllOptions 老客户端（未升级的前端）不会带上新增字段，
// 这里把整组零值补齐成默认值，避免整次保存被校验拒绝。
func fillUnsetAmllOptions(p *model.AmllPreferences) {
	def := model.DefaultUserPreferences().AMLL
	if p.PaletteAlgorithm == "" {
		p.PaletteAlgorithm = def.PaletteAlgorithm
	}
	if p.Titanium == (model.AmllTitaniumOptions{}) {
		p.Titanium = def.Titanium
	}
	if p.PosYSpring == (model.AmllSpringParams{}) {
		p.PosYSpring = def.PosYSpring
	}
	if p.ScaleSpring == (model.AmllSpringParams{}) {
		p.ScaleSpring = def.ScaleSpring
	}
}

func validateAmllPreferences(p *model.AmllPreferences) error {
	if !amllBackgroundRenderers[p.Renderer] {
		return ErrInvalidInput
	}
	if p.FlowSpeed < 0.1 || p.FlowSpeed > 10 {
		return ErrInvalidInput
	}
	if p.FPS < 24 || p.FPS > 120 {
		return ErrInvalidInput
	}
	if p.RenderScale < 0.5 || p.RenderScale > 2 {
		return ErrInvalidInput
	}
	if !amllSizePresets[p.SizePreset] {
		return ErrInvalidInput
	}
	p.FontFamily = strings.TrimSpace(p.FontFamily)
	if utf8.RuneCountInString(p.FontFamily) > maxFontFamilyLen {
		return ErrInvalidInput
	}
	if p.FontWeight < 100 || p.FontWeight > 900 {
		return ErrInvalidInput
	}
	p.LetterSpacing = strings.TrimSpace(p.LetterSpacing)
	if p.LetterSpacing == "" {
		p.LetterSpacing = "normal"
	}
	if utf8.RuneCountInString(p.LetterSpacing) > maxLetterSpacingLen {
		return ErrInvalidInput
	}
	p.TranslationLanguage = strings.TrimSpace(p.TranslationLanguage)
	if p.TranslationLanguage != "" && p.TranslationLanguage != "auto" {
		if utf8.RuneCountInString(p.TranslationLanguage) > maxLanguageTagLen ||
			!translationLanguagePattern.MatchString(p.TranslationLanguage) {
			return ErrInvalidInput
		}
	}
	// AMLL 要求逐词渐变宽度不能为 0
	if p.WordFadeWidth < 0.05 || p.WordFadeWidth > 2 {
		return ErrInvalidInput
	}
	if !amllPaletteAlgorithms[p.PaletteAlgorithm] {
		return ErrInvalidInput
	}
	if err := validateRendererOptions(p); err != nil {
		return err
	}
	if err := validateSpringParams(p.PosYSpring); err != nil {
		return err
	}
	if err := validateSpringParams(p.ScaleSpring); err != nil {
		return err
	}
	return nil
}

// validateRendererOptions 渲染器专属选项的取值范围
func validateRendererOptions(p *model.AmllPreferences) error {
	for _, v := range []float64{
		p.Titanium.Grain,
		p.Titanium.Sparkle,
		p.Titanium.Sheen,
		p.Titanium.Metalness,
	} {
		if v < 0 || v > 1 {
			return ErrInvalidInput
		}
	}
	if p.Titanium.CrestShiftMs < 0 || p.Titanium.CrestShiftMs > 10000 {
		return ErrInvalidInput
	}
	return nil
}

// validateSpringParams 弹簧参数的取值范围
func validateSpringParams(p model.AmllSpringParams) error {
	if p.Mass < 0.1 || p.Mass > 10 {
		return ErrInvalidInput
	}
	if p.Damping < 0 || p.Damping > 100 {
		return ErrInvalidInput
	}
	if p.Stiffness < 0 || p.Stiffness > 1000 {
		return ErrInvalidInput
	}
	return nil
}

func validateEditorPreferences(p *EditorPreferencesPatch) error {
	if p.Opacity < 0 || p.Opacity > 1 {
		return ErrInvalidInput
	}
	if p.Mask < 0 || p.Mask > 1 {
		return ErrInvalidInput
	}
	if p.Blur < 0 || p.Blur > 24 {
		return ErrInvalidInput
	}
	if p.Brightness < 0.2 || p.Brightness > 1.6 {
		return ErrInvalidInput
	}
	return nil
}
