package service

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/config"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"

	"github.com/cybaka520/AMLLHub-Music-API/pkg/models"
	"github.com/cybaka520/AMLLHub-Music-API/pkg/qm"
)

const (
	qmSearchTTL   = 10 * time.Minute
	qmSongTTL     = 10 * time.Minute
	qmPlaylistTTL = 30 * time.Minute
)

// qmLevels 支持的音质档位
var qmLevels = map[string]struct{}{
	"hi-res":   {},
	"lossless": {},
	"hq":       {},
	"sq":       {},
	"lq":       {},
}

// 上游登录失效业务码（与 qm 库内部常量一致）
const (
	qmCodeNeedLogin = 1000
	qmCodeAuthFail  = 2001
)

// qmUpstreamErrRe 匹配 qm 库未导出错误 requestError 的文本：
// "qm: 上游返回异常 outer=0 inner=404 (music.pf_song_detail_svr.get_song_detail_yqq)"
var qmUpstreamErrRe = regexp.MustCompile(`qm: 上游返回异常 outer=(\d+) inner=(\d+) \(([^)]+)\)`)

// QMMusicResult 单曲解析结果：qm 原始字段 + 结构化歌词
type QMMusicResult struct {
	*qm.MusicResponse
	// Lyrics 结构化歌词（QRC 逐字优先，退回 LRC）
	Lyrics *OnlineLyric `json:"lyrics,omitempty"`
}

// QMSongIDResult mid / 数字 id 互转结果
type QMSongIDResult struct {
	ID  int64  `json:"id"`
	Mid string `json:"mid"`
}

// QMMusicServicel
type QMMusicService struct {
	cfg   *config.Config
	redis *redis.Client
	store *qmRedisStore

	mu     sync.RWMutex
	client *qm.Client
}

// NewQMMusicService 构造函数
func NewQMMusicService(cfg *config.Config, redisClient *redis.Client) *QMMusicService {
	cookie := strings.TrimSpace(cfg.QM.Cookie)
	store := newQMCookieStore(redisClient, cfg.QM.CookieKey, cookie, cfg.Security.CredentialEncryptionKey)
	loaded, _ := store.Load()

	if loaded == "" {
		logrus.Warn("QM_COOKIE not set, qq music will run in anonymous mode (search only)")
	}

	return &QMMusicService{
		cfg:    cfg,
		redis:  redisClient,
		store:  store,
		client: qm.NewClient(loaded, qm.WithCookieStore(store)),
	}
}

func (s *QMMusicService) getClient() *qm.Client {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.client
}

// Credential 返回当前生效的 QQ 音乐 Cookie（未登录为空）
func (s *QMMusicService) Credential() string {
	if client := s.getClient(); client != nil {
		return client.Cookie()
	}
	return ""
}

// SetCredential 持久化新凭据并热更新解析客户端
func (s *QMMusicService) SetCredential(cookie string) {
	cookie = strings.TrimSpace(cookie)
	if cookie == "" {
		s.ClearCredential()
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.store.Save(cookie)
	s.client = qm.NewClient(cookie, qm.WithCookieStore(s.store))
	logrus.Info("qm credential updated at runtime")
}

// RefreshCredential 主动触发一次凭据续期（内部单飞，成功后由底层客户端写回存储并更新内存）
func (s *QMMusicService) RefreshCredential(ctx context.Context) error {
	client := s.getClient()
	if client == nil || strings.TrimSpace(client.Cookie()) == "" {
		return fmt.Errorf("%w: QM 凭据未登录", ErrUpstreamUnavailable)
	}
	if err := client.RefreshCredential(ctx); err != nil {
		return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	return nil
}

// ClearCredential 彻底退出：清空内存与 Redis 凭据，重启后也不再回退环境变量初值
func (s *QMMusicService) ClearCredential() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.store.Clear(); err != nil {
		return err
	}
	s.client = qm.NewClient("", qm.WithCookieStore(s.store))
	logrus.Info("qm credential cleared")
	return nil
}

// Search 搜索歌曲，limit 收敛到 1..100
func (s *QMMusicService) Search(ctx context.Context, keywords string, limit int) (*qm.SearchResponse, error) {
	keywords = strings.TrimSpace(keywords)
	if keywords == "" {
		return nil, fmt.Errorf("%w: keywords 不能为空", ErrInvalidInput)
	}
	if limit < 1 {
		limit = 1
	} else if limit > 100 {
		limit = 100
	}

	cacheKey := fmt.Sprintf("qm:search:%s:%d", keywords, limit)
	if cached, ok := getCachedJSON[qm.SearchResponse](ctx, s.redis, cacheKey); ok {
		return &cached, nil
	}

	resp, err := s.getClient().Search(ctx, keywords, limit)
	if err != nil {
		return nil, s.wrapErr("search", err)
	}
	setCachedJSON(ctx, s.redis, cacheKey, resp, qmSearchTTL)
	return resp, nil
}

// GetSong 获取歌曲详情
func (s *QMMusicService) GetSong(ctx context.Context, idOrMid string) (*qm.Song, error) {
	idOrMid = strings.TrimSpace(idOrMid)
	if idOrMid == "" {
		return nil, fmt.Errorf("%w: id 不能为空", ErrInvalidInput)
	}

	cacheKey := "qm:song:" + idOrMid
	if cached, ok := getCachedJSON[qm.Song](ctx, s.redis, cacheKey); ok {
		return &cached, nil
	}

	song, err := s.getClient().GetSong(ctx, idOrMid)
	if err != nil {
		return nil, s.wrapErr("song", err)
	}
	setCachedJSON(ctx, s.redis, cacheKey, song, qmSongTTL)
	return song, nil
}

// ParseMusic 解析单曲直链与歌词
func (s *QMMusicService) ParseMusic(ctx context.Context, idOrMid, level string) (*QMMusicResult, error) {
	idOrMid = strings.TrimSpace(idOrMid)
	if idOrMid == "" {
		return nil, fmt.Errorf("%w: songId 不能为空", ErrInvalidInput)
	}
	level = strings.TrimSpace(level)
	if level == "" {
		level = "hq"
	}
	if _, ok := qmLevels[level]; !ok {
		return nil, fmt.Errorf("%w: 不支持的音质 %s", ErrInvalidInput, level)
	}

	music, err := s.getClient().ParseMusic(ctx, idOrMid, level)
	if err != nil {
		return nil, s.wrapErr("parse-music", err)
	}

	// 凭据无效时上游可能返回无法解密的二进制块，这里统一剔除
	music.Lyric = sanitizeLyricText(music.Lyric)
	music.QRC = sanitizeLyricText(music.QRC)
	music.Translation = sanitizeLyricText(music.Translation)
	music.Romaji = sanitizeLyricText(music.Romaji)

	return &QMMusicResult{
		MusicResponse: music,
		Lyrics:        BuildOnlineLyric(music.Lyric, music.QRC, music.Translation, music.Romaji),
	}, nil
}

// ParsePlaylist 解析歌单
func (s *QMMusicService) ParsePlaylist(ctx context.Context, playlistID string) (*qm.PlaylistResponse, error) {
	playlistID = strings.TrimSpace(playlistID)
	if playlistID == "" {
		return nil, fmt.Errorf("%w: playlistId 不能为空", ErrInvalidInput)
	}

	cacheKey := "qm:playlist:" + playlistID
	if cached, ok := getCachedJSON[qm.PlaylistResponse](ctx, s.redis, cacheKey); ok {
		return &cached, nil
	}

	resp, err := s.getClient().ParsePlaylist(ctx, playlistID)
	if err != nil {
		return nil, s.wrapErr("parse-playlist", err)
	}
	setCachedJSON(ctx, s.redis, cacheKey, resp, qmPlaylistTTL)
	return resp, nil
}

// Convert 在 mid 与数字 id 之间互转，输入支持链接
func (s *QMMusicService) Convert(ctx context.Context, idOrMid string) (*QMSongIDResult, error) {
	song, err := s.GetSong(ctx, idOrMid)
	if err != nil {
		return nil, err
	}
	return &QMSongIDResult{ID: song.ID, Mid: song.Mid}, nil
}

// wrapErr 把 qm 库错误归类为 service 层错误类型
func (s *QMMusicService) wrapErr(action string, err error) error {
	if err == nil {
		return nil
	}

	var apiErr *models.APIError
	if errors.As(err, &apiErr) {
		if apiErr.Code == 400 {
			return fmt.Errorf("%w: %s", ErrInvalidInput, apiErr.Message)
		}
		// 歌单接口把「歌单不存在」表达为 404 业务错误
		if apiErr.Code == 404 {
			return ErrNotFound
		}
		logrus.WithError(err).WithField("action", action).Warn("qm upstream api error")
		return fmt.Errorf("%w: %s", ErrUpstreamUnavailable, apiErr.Message)
	}

	switch {
	case errors.Is(err, qm.ErrNoPlayableURL):
		return ErrNoPlayableURL
	case errors.Is(err, qm.ErrCredentialExpired):
		logrus.WithError(err).WithField("action", action).Warn("qm credential expired")
		return ErrQMCredentialExpired
	case errors.Is(err, qm.ErrSongNotFound):
		return ErrNotFound
	}

	// 上游业务码异常
	// 歌曲不存在时详情接口对 mid 返回 404、对越界数字 id 返回 500，都按未找到处理。
	if m := qmUpstreamErrRe.FindStringSubmatch(err.Error()); m != nil {
		inner, _ := strconv.Atoi(m[2])
		switch {
		case m[1] == "404" || inner == 404:
			return ErrNotFound
		case inner == 500 && strings.HasPrefix(m[3], "music.pf_song_detail_svr"):
			return ErrNotFound
		case inner == qmCodeNeedLogin || inner == qmCodeAuthFail:
			logrus.WithError(err).WithField("action", action).Warn("qm credential expired")
			return ErrQMCredentialExpired
		}
	}

	logrus.WithError(err).WithField("action", action).Warn("qm request failed")
	return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
}
