package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	logrus "github.com/sirupsen/logrus"
)

// clipUpstreamBody 截断上游错误响应体，避免整段 HTML/大响应进入错误信息、前端响应与日志
func clipUpstreamBody(raw []byte) string {
	return pkg.Truncate(strings.TrimSpace(string(raw)), 300)
}

// 音源平台标识
const (
	MusicPlatformNetease = "netease"
	MusicPlatformQQMusic = "qqmusic"

	musicLoginTypeQQ = "qq"
	musicLoginTypeWX = "wx"

	musicQRStateWaiting = "waiting"
	musicQRStateScanned = "scanned"
	musicQRStateSuccess = "success"
	musicQRStateExpired = "expired"
)

var (
	// ErrMusicPlatformInvalid 不支持的音源平台
	ErrMusicPlatformInvalid = errors.New("unsupported music platform")
	// ErrMusicLoginTypeInvalid 不支持的扫码登录方式
	ErrMusicLoginTypeInvalid = errors.New("unsupported music login type")
	// ErrMusicQRKeyMissing 缺少二维码 key
	ErrMusicQRKeyMissing = errors.New("missing qr key")
	// ErrMusicCredentialInvalid 音源凭据无效或已过期
	ErrMusicCredentialInvalid = errors.New("music credential invalid")
)

// MusicAccountProfile 音源账号资料
type MusicAccountProfile struct {
	UserID    string `json:"userId"`
	Nickname  string `json:"nickname"`
	AvatarURL string `json:"avatarUrl"`
	IsVIP     bool   `json:"isVip"`
	VIPLevel  int    `json:"vipLevel,omitempty"`
	VIPType   int    `json:"vipType,omitempty"`
}

// MusicAccountStatus 单个音源账号状态
type MusicAccountStatus struct {
	Platform      string               `json:"platform"`
	LoggedIn      bool                 `json:"loggedIn"`
	HasCredential bool                 `json:"hasCredential"`
	Profile       *MusicAccountProfile `json:"profile,omitempty"`
	Message       string               `json:"message,omitempty"`
}

// MusicAccountsStatus 网易云与 QQ 音乐账号状态
type MusicAccountsStatus struct {
	Netease *MusicAccountStatus `json:"netease"`
	QQMusic *MusicAccountStatus `json:"qqmusic"`
}

// MusicQRCode 扫码登录二维码
type MusicQRCode struct {
	Key       string `json:"key"`
	Content   string `json:"content"`
	LoginType string `json:"loginType,omitempty"`
}

// MusicQRCheckResult 扫码登录轮询结果
type MusicQRCheckResult struct {
	State     string               `json:"state"`
	Nickname  string               `json:"nickname,omitempty"`
	AvatarURL string               `json:"avatarUrl,omitempty"`
	Profile   *MusicAccountProfile `json:"profile,omitempty"`
}

// MusicAccountService 音源账号管理服务
type MusicAccountService struct {
	cloud *CloudMusicService
	qm    *QMMusicService
	http  *http.Client
	// redirectHTTP 不跟随重定向，用于 QQ 扫码授权链路
	redirectHTTP *http.Client
	// wxHTTP 微信扫码长轮询专用（超时略低于前端 30s 请求超时）
	wxHTTP *http.Client

	// 网易云 Cookie 自动续期状态（本实例单飞 + 内存时间兜底）
	ncmRefreshMu            sync.Mutex
	ncmRefreshing           bool
	ncmLastRefreshAt        int64
	ncmLastRefreshAttemptAt int64
}

// NewMusicAccountService 构造函数
func NewMusicAccountService(cloud *CloudMusicService, qm *QMMusicService) *MusicAccountService {
	return &MusicAccountService{
		cloud: cloud,
		qm:    qm,
		http:  &http.Client{Timeout: 15 * time.Second},
		redirectHTTP: &http.Client{
			Timeout:       15 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		wxHTTP: &http.Client{Timeout: 25 * time.Second},
	}
}

func validateMusicPlatform(platform string) error {
	if platform != MusicPlatformNetease && platform != MusicPlatformQQMusic {
		return ErrMusicPlatformInvalid
	}
	return nil
}

// normalizeMusicLoginType 校验扫码登录方式
func normalizeMusicLoginType(platform, loginType string) (string, error) {
	if platform == MusicPlatformNetease {
		return "", nil
	}
	loginType = strings.ToLower(strings.TrimSpace(loginType))
	if loginType == "" {
		loginType = musicLoginTypeQQ
	}
	if loginType != musicLoginTypeQQ && loginType != musicLoginTypeWX {
		return "", ErrMusicLoginTypeInvalid
	}
	return loginType, nil
}

func (s *MusicAccountService) credentialFor(platform string) string {
	switch platform {
	case MusicPlatformNetease:
		if s.cloud != nil {
			return s.cloud.Credential()
		}
	case MusicPlatformQQMusic:
		if s.qm != nil {
			return s.qm.Credential()
		}
	}
	return ""
}

// Status 并发查询网易云与 QQ 音乐账号状态
func (s *MusicAccountService) Status(ctx context.Context) *MusicAccountsStatus {
	result := &MusicAccountsStatus{}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		result.Netease = s.platformStatus(ctx, MusicPlatformNetease)
	}()
	go func() {
		defer wg.Done()
		result.QQMusic = s.platformStatus(ctx, MusicPlatformQQMusic)
	}()
	wg.Wait()
	return result
}

func (s *MusicAccountService) platformStatus(ctx context.Context, platform string) *MusicAccountStatus {
	st := &MusicAccountStatus{Platform: platform}
	cookie := s.credentialFor(platform)
	st.HasCredential = strings.TrimSpace(cookie) != ""
	if !st.HasCredential {
		return st
	}

	profile, err := s.fetchProfile(ctx, platform, cookie, true)
	if err != nil {
		logrus.WithError(err).WithField("platform", platform).Warn("check music account status failed")
		st.Message = "账号状态校验失败"
		return st
	}
	if profile == nil {
		st.Message = "登录状态已失效，请重新登录"
		return st
	}
	st.LoggedIn = true
	st.Profile = profile
	if platform == MusicPlatformNetease {
		// 已登录时按需触发 24h 续期检查（后台定时任务之外的双保险）
		s.triggerNeteaseRefreshAsync()
	}
	return st
}

func (s *MusicAccountService) fetchProfile(ctx context.Context, platform, cookie string, allowRefresh bool) (*MusicAccountProfile, error) {
	switch platform {
	case MusicPlatformNetease:
		return s.neteaseFetchProfile(ctx, cookie)
	case MusicPlatformQQMusic:
		return s.qqFetchProfile(ctx, cookie, allowRefresh)
	default:
		return nil, ErrMusicPlatformInvalid
	}
}

// Logout 退出指定平台账号：清除本地持久化凭据，网易云同时通知上游登出
func (s *MusicAccountService) Logout(ctx context.Context, platform string) error {
	if err := validateMusicPlatform(platform); err != nil {
		return err
	}
	switch platform {
	case MusicPlatformNetease:
		if cookie := s.credentialFor(platform); cookie != "" {
			if err := s.neteaseLogout(ctx, cookie); err != nil {
				logrus.WithError(err).Warn("netease upstream logout failed")
			}
		}
		if s.cloud != nil {
			if err := s.cloud.ClearCredential(); err != nil {
				return fmt.Errorf("%w: 保存登出状态失败，请稍后重试", ErrUpstreamUnavailable)
			}
		}
	case MusicPlatformQQMusic:
		if s.qm != nil {
			if err := s.qm.ClearCredential(); err != nil {
				return fmt.Errorf("%w: 保存登出状态失败，请稍后重试", ErrUpstreamUnavailable)
			}
		}
	}
	return nil
}

// CreateQR 生成指定平台的扫码登录二维码
func (s *MusicAccountService) CreateQR(ctx context.Context, platform, loginType string) (*MusicQRCode, error) {
	if err := validateMusicPlatform(platform); err != nil {
		return nil, err
	}
	loginType, err := normalizeMusicLoginType(platform, loginType)
	if err != nil {
		return nil, err
	}
	switch platform {
	case MusicPlatformNetease:
		return s.neteaseCreateQR(ctx)
	case MusicPlatformQQMusic:
		return s.qqCreateQR(ctx, loginType)
	default:
		return nil, ErrMusicPlatformInvalid
	}
}

// CheckQR 轮询扫码登录状态；确认登录后立即持久化凭据并热更新解析客户端
func (s *MusicAccountService) CheckQR(ctx context.Context, platform, loginType, key string) (*MusicQRCheckResult, error) {
	if err := validateMusicPlatform(platform); err != nil {
		return nil, err
	}
	loginType, err := normalizeMusicLoginType(platform, loginType)
	if err != nil {
		return nil, err
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, ErrMusicQRKeyMissing
	}

	switch platform {
	case MusicPlatformNetease:
		result, cookie, err := s.neteaseCheckQR(ctx, key)
		if err != nil {
			return nil, err
		}
		if result.State == musicQRStateSuccess && cookie != "" && s.cloud != nil {
			s.cloud.SetCredential(cookie)
		}
		return result, nil
	case MusicPlatformQQMusic:
		result, cookie, err := s.qqCheckQR(ctx, loginType, key)
		if err != nil {
			return nil, err
		}
		if result.State == musicQRStateSuccess && cookie != "" && s.qm != nil {
			s.qm.SetCredential(cookie)
		}
		return result, nil
	default:
		return nil, ErrMusicPlatformInvalid
	}
}

// LoginWithCookie 使用手动粘贴的 Cookie 登录，校验有效后才保存
func (s *MusicAccountService) LoginWithCookie(ctx context.Context, platform, rawCookie string) (*MusicAccountProfile, error) {
	if err := validateMusicPlatform(platform); err != nil {
		return nil, err
	}
	rawCookie = strings.TrimSpace(rawCookie)
	if rawCookie == "" {
		return nil, fmt.Errorf("%w: Cookie 不能为空", ErrInvalidInput)
	}

	var cookie string
	switch platform {
	case MusicPlatformNetease:
		normalized, err := normalizeNeteaseCookieForLogin(rawCookie)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrInvalidInput, err)
		}
		cookie = normalized
	case MusicPlatformQQMusic:
		normalized, err := normalizeQQMusicCookieForLogin(rawCookie)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrInvalidInput, err)
		}
		cookie = normalized
	default:
		return nil, ErrMusicPlatformInvalid
	}

	profile, err := s.fetchProfile(ctx, platform, cookie, false)
	if err != nil {
		return nil, err
	}
	if profile == nil {
		return nil, ErrMusicCredentialInvalid
	}

	switch platform {
	case MusicPlatformNetease:
		if s.cloud != nil {
			s.cloud.SetCredential(cookie)
		}
	case MusicPlatformQQMusic:
		if s.qm != nil {
			s.qm.SetCredential(cookie)
		}
	}
	return profile, nil
}
