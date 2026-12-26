package service

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"

	netease "github.com/cybaka520/AMLLHub-Music-API/pkg"
	"github.com/cybaka520/AMLLHub-Music-API/pkg/models"
	"github.com/cybaka520/AMLLHub-Music-API/pkg/utils"
)

// CloudMusicService 网易云解析服务
type CloudMusicService struct {
	cfg   *config.Config
	redis *redis.Client
	store *qmRedisStore

	mu     sync.RWMutex
	client *netease.Client
	token  string
}

// NewCloudMusicService 构造函数；优先使用持久化凭据，未配置时 client=nil，调用时返回错误
func NewCloudMusicService(cfg *config.Config, redisClient *redis.Client) *CloudMusicService {
	s := &CloudMusicService{cfg: cfg, redis: redisClient}
	s.store = newNCMCredentialStore(redisClient, cfg.NCM.CookieKey, cfg.NCM.MusicU, cfg.Security.CredentialEncryptionKey)

	cookie, _ := s.store.Load()
	cookie = normalizeNeteaseCookie(cookie)
	if cookie == "" {
		logrus.Warn("NCM_MUSIC_U not set, cloud music parse API will be disabled")
		return s
	}
	s.token = cookie
	s.client = netease.NewClient(cookie)
	return s
}

// normalizeNeteaseCookie 允许只填 MUSIC_U 值或完整 Cookie 串
func normalizeNeteaseCookie(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "=") {
		return "MUSIC_U=" + raw
	}
	return raw
}

func (s *CloudMusicService) getClient() *netease.Client {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.client
}

// Credential 返回当前生效的网易云 Cookie（未登录为空）
func (s *CloudMusicService) Credential() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.token
}

// SetCredential 持久化新凭据并热更新解析客户端
func (s *CloudMusicService) SetCredential(cookie string) {
	cookie = normalizeNeteaseCookie(cookie)
	if cookie == "" {
		s.ClearCredential()
		return
	}
	client := netease.NewClient(cookie)
	s.mu.Lock()
	_ = s.store.Save(cookie)
	s.token = cookie
	s.client = client
	s.mu.Unlock()
	logrus.Info("ncm credential updated at runtime")
}

// ReplaceCredential 自动续期专用：仅当当前凭据仍为 expected 时才替换，
// 避免续期期间用户登出或切换账号后旧结果覆盖新状态；返回是否替换成功。
func (s *CloudMusicService) ReplaceCredential(expected, next string) bool {
	next = normalizeNeteaseCookie(next)
	if next == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token != expected {
		return false
	}
	_ = s.store.Save(next)
	s.token = next
	s.client = netease.NewClient(next)
	logrus.Info("ncm credential refreshed at runtime")
	return true
}

// ClearCredential 彻底退出：清空内存与 Redis 凭据，重启后也不再回退环境变量初值
func (s *CloudMusicService) ClearCredential() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.store.Clear(); err != nil {
		return err
	}
	s.token = ""
	s.client = nil
	logrus.Info("ncm credential cleared")
	return nil
}

// Search 搜索音乐
func (s *CloudMusicService) Search(ctx context.Context, keywords string, limit int) (*models.SearchResponse, error) {
	client := s.getClient()
	if client == nil {
		return nil, fmt.Errorf("%w: NCM_MUSIC_U 未配置", ErrUpstreamUnavailable)
	}
	if keywords = strings.TrimSpace(keywords); keywords == "" {
		return nil, ErrInvalidInput
	}
	if limit < 1 {
		limit = 1
	} else if limit > 100 {
		limit = 100
	}

	cacheKey := fmt.Sprintf("ncm:search:%s:%d", keywords, limit)
	if cached, ok := getCachedJSON[models.SearchResponse](ctx, s.redis, cacheKey); ok {
		return &cached, nil
	}

	resp, err := client.Search(ctx, keywords, limit)
	if err != nil {
		logrus.WithError(err).Warn("ncm search failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	// 上游业务错误直接透传，不缓存
	if resp.Code != 200 || resp.Error != "" {
		logrus.WithField("code", resp.Code).WithField("error", resp.Error).Warn("ncm search upstream error")
		return resp, ErrUpstreamUnavailable
	}

	setCachedJSON(ctx, s.redis, cacheKey, resp, 10*time.Minute)
	return resp, nil
}

// ParseMusic 通过音乐 ID 解析单曲
func (s *CloudMusicService) ParseMusic(ctx context.Context, songID, level string) (*models.MusicResponse, error) {
	client := s.getClient()
	if client == nil {
		return nil, fmt.Errorf("%w: NCM_MUSIC_U 未配置", ErrUpstreamUnavailable)
	}
	if !isValidLevel(level) {
		return nil, ErrInvalidInput
	}

	// 规范化 ID：从 URL 中提取纯 ID 作为缓存键，避免同资源多 key
	normalizedID, err := utils.ExtractSongID(songID)
	if err != nil {
		return nil, ErrInvalidInput
	}

	cacheKey := fmt.Sprintf("ncm:parse-music:%s:%s", normalizedID, level)
	if cached, ok := getCachedJSON[models.MusicResponse](ctx, s.redis, cacheKey); ok {
		return &cached, nil
	}

	resp, err := client.ParseMusic(ctx, songID, level)
	if err != nil {
		logrus.WithError(err).Warn("ncm parse-music failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	// 上游业务错误直接透传，不缓存
	if resp.Code != 200 || resp.Error != "" {
		logrus.WithField("code", resp.Code).WithField("error", resp.Error).Warn("ncm parse-music upstream error")
		return resp, ErrUpstreamUnavailable
	}

	setCachedJSON(ctx, s.redis, cacheKey, resp, 20*time.Minute)
	return resp, nil
}

// ParsePlaylist 解析歌单
func (s *CloudMusicService) ParsePlaylist(ctx context.Context, playlistID string) (*models.PlaylistResponse, error) {
	client := s.getClient()
	if client == nil {
		return nil, fmt.Errorf("%w: NCM_MUSIC_U 未配置", ErrUpstreamUnavailable)
	}

	// 规范化 ID
	normalizedID, err := utils.ExtractPlaylistID(playlistID)
	if err != nil {
		return nil, ErrInvalidInput
	}

	cacheKey := fmt.Sprintf("ncm:parse-playlist:%s", normalizedID)
	if cached, ok := getCachedJSON[models.PlaylistResponse](ctx, s.redis, cacheKey); ok {
		return &cached, nil
	}

	resp, err := client.ParsePlaylist(ctx, playlistID)
	if err != nil {
		logrus.WithError(err).Warn("ncm parse-playlist failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	// 上游业务错误直接透传，不缓存
	if resp.Code != 200 || resp.Error != "" {
		logrus.WithField("code", resp.Code).WithField("error", resp.Error).Warn("ncm parse-playlist upstream error")
		return resp, ErrUpstreamUnavailable
	}

	setCachedJSON(ctx, s.redis, cacheKey, resp, 30*time.Minute)
	return resp, nil
}

// isValidLevel 校验音质等级
func isValidLevel(level string) bool {
	switch level {
	case "standard", "exhigh", "lossless", "hires",
		"jyeffect", "jymaster", "sky", "dolby":
		return true
	}
	return false
}
