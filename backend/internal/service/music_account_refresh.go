package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

const (
	// ncmCredentialRefreshInterval 网易云 MUSIC_U 续期间隔
	ncmCredentialRefreshInterval = 24 * time.Hour
	// ncmCredentialRefreshCheckInterval 后台检查间隔
	ncmCredentialRefreshCheckInterval = 30 * time.Minute
	ncmCredentialRefreshTimeout       = 20 * time.Second
	ncmCredentialRefreshAtKey         = "ncm:token_refresh_at"
	ncmCredentialRefreshLockKey       = "ncm:token_refresh_lock"
	ncmCredentialRefreshLockTTL       = 2 * time.Minute
)

var ncmRefreshReleaseScript = redis.NewScript(
	`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
)

// StartAutoRefresh 启动音源 Cookie 自动续期后台任务
func (s *MusicAccountService) StartAutoRefresh(ctx context.Context) {
	pkg.GoSafe("music-account-auto-refresh", func() {
		ticker := time.NewTicker(ncmCredentialRefreshCheckInterval)
		defer ticker.Stop()
		s.refreshNeteaseIfDue(ctx, false)
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.refreshNeteaseIfDue(ctx, false)
			}
		}
	})
	logrus.Infof("music account auto refresh scheduled, interval=%s", ncmCredentialRefreshCheckInterval)
}

// triggerNeteaseRefreshAsync 查询到网易云已登录后异步检查是否到期
// 参考 SPlayer Next：fetchStatus 成功后按需触发续期
func (s *MusicAccountService) triggerNeteaseRefreshAsync() {
	pkg.GoSafe("music-account-ncm-refresh", func() {
		s.refreshNeteaseIfDue(context.Background(), false)
	})
}

// refreshNeteaseIfDue 到期后调用 /api/login/token/refresh 延长 MUSIC_U 有效期并热更新凭据
func (s *MusicAccountService) refreshNeteaseIfDue(ctx context.Context, force bool) {
	if s.cloud == nil {
		return
	}
	if strings.TrimSpace(s.cloud.Credential()) == "" {
		return
	}

	now := time.Now().Unix()
	interval := int64(ncmCredentialRefreshInterval / time.Second)
	if !force && now-s.lastNeteaseRefreshAt(ctx) < interval {
		return
	}

	// 本实例单飞：已有续期在跑时直接跳过
	s.ncmRefreshMu.Lock()
	if s.ncmRefreshing {
		s.ncmRefreshMu.Unlock()
		return
	}
	s.ncmRefreshing = true
	s.ncmRefreshMu.Unlock()
	defer func() {
		s.ncmRefreshMu.Lock()
		s.ncmRefreshing = false
		s.ncmRefreshMu.Unlock()
	}()

	// 多副本通过 Redis 锁避免并发续期；Redis 不可用时退化为单实例执行
	token, locked, err := s.acquireNcmRefreshLock(ctx)
	if err != nil {
		logrus.WithError(err).Warn("ncm: 获取续期锁失败，退化为本实例执行")
	} else if !locked {
		return
	}
	if token != "" {
		defer s.releaseNcmRefreshLock(token)
	}

	// 拿到锁后再检查一次持久化时间，可能其它副本刚完成续期
	if !force && now-s.persistedNcmRefreshAt(ctx) < interval {
		return
	}

	expected := strings.TrimSpace(s.cloud.Credential())
	if expected == "" {
		return
	}

	s.ncmRefreshMu.Lock()
	s.ncmLastRefreshAttemptAt = time.Now().Unix()
	s.ncmRefreshMu.Unlock()

	refreshCtx, cancel := context.WithTimeout(ctx, ncmCredentialRefreshTimeout)
	defer cancel()
	next, renewed, err := s.neteaseRefreshCredential(refreshCtx, expected)
	if err != nil {
		logrus.WithError(err).Warn("ncm: Cookie 自动续期失败")
		return
	}
	if next == "" {
		return
	}
	if next != expected && !s.cloud.ReplaceCredential(expected, next) {
		logrus.Info("ncm: 续期期间凭据已变更（登出或切换账号），丢弃本次结果")
		return
	}
	if renewed {
		finished := time.Now().Unix()
		s.ncmRefreshMu.Lock()
		s.ncmLastRefreshAt = finished
		s.ncmRefreshMu.Unlock()
		s.saveNcmRefreshAt(finished)
		logrus.Info("ncm: Cookie 自动续期成功")
	}
}

func (s *MusicAccountService) lastNeteaseRefreshAt(ctx context.Context) int64 {
	s.ncmRefreshMu.Lock()
	attempt := s.ncmLastRefreshAttemptAt
	success := s.ncmLastRefreshAt
	s.ncmRefreshMu.Unlock()

	if persisted := s.persistedNcmRefreshAt(ctx); persisted > success {
		success = persisted
	}
	if attempt > success {
		return attempt
	}
	return success
}

func (s *MusicAccountService) persistedNcmRefreshAt(ctx context.Context) int64 {
	if s.cloud == nil || s.cloud.redis == nil {
		return 0
	}
	queryCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	v, err := s.cloud.redis.Get(queryCtx, ncmCredentialRefreshAtKey).Int64()
	if err != nil {
		return 0
	}
	return v
}

func (s *MusicAccountService) saveNcmRefreshAt(ts int64) {
	if s.cloud == nil || s.cloud.redis == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := s.cloud.redis.Set(ctx, ncmCredentialRefreshAtKey, ts, 0).Err(); err != nil {
		logrus.WithError(err).Warn("ncm: 保存续期时间失败")
	}
}

// acquireNcmRefreshLock 抢占续期分布式锁；Redis 不可用时退化为单实例执行
func (s *MusicAccountService) acquireNcmRefreshLock(ctx context.Context) (string, bool, error) {
	if s.cloud == nil || s.cloud.redis == nil {
		return "", true, nil
	}
	lockCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	token := uuid.NewString()
	ok, err := s.cloud.redis.SetNX(lockCtx, ncmCredentialRefreshLockKey, token, ncmCredentialRefreshLockTTL).Result()
	if err != nil {
		return "", false, err
	}
	return token, ok, nil
}

func (s *MusicAccountService) releaseNcmRefreshLock(token string) {
	if s.cloud == nil || s.cloud.redis == nil || token == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := ncmRefreshReleaseScript.Run(ctx, s.cloud.redis, []string{ncmCredentialRefreshLockKey}, token).Err(); err != nil {
		logrus.WithError(err).Warn("ncm: 释放续期锁失败")
	}
}

// neteaseRefreshCredential 调用网易云登录态续期接口，合并 Set-Cookie 返回新凭据
func (s *MusicAccountService) neteaseRefreshCredential(ctx context.Context, cookieStr string) (string, bool, error) {
	body, setCookies, err := s.neteaseEAPIRequest(ctx, "/api/login/token/refresh", map[string]any{
		"timestamp": time.Now().UnixMilli(),
	}, cookieStr)
	if err != nil {
		return "", false, err
	}

	var resp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Msg     string `json:"msg"`
		Cookie  string `json:"cookie"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return "", false, fmt.Errorf("解析网易云续期响应失败: %w", err)
	}
	if resp.Code != 200 {
		return "", false, fmt.Errorf("网易云续期失败 code=%d %s", resp.Code, firstNonEmptyText(resp.Message, resp.Msg))
	}

	oldCookies := parseCookieHeader(cookieStr)
	merged := make(map[string]string, len(oldCookies)+len(setCookies))
	for k, v := range oldCookies {
		merged[k] = v
	}
	changed := false
	apply := func(patch map[string]string) {
		for k, v := range patch {
			k = strings.TrimSpace(k)
			v = strings.TrimSpace(v)
			if k == "" || v == "" {
				continue
			}
			if merged[k] != v {
				merged[k] = v
				changed = true
			}
		}
	}
	apply(setCookies)
	if strings.TrimSpace(resp.Cookie) != "" {
		apply(parseCookieHeader(resp.Cookie))
	}
	if strings.TrimSpace(merged["MUSIC_U"]) == "" {
		return "", false, errors.New("网易云续期响应缺少 MUSIC_U")
	}
	if !changed {
		return cookieStr, false, nil
	}
	renewed := strings.TrimSpace(merged["MUSIC_U"]) != strings.TrimSpace(oldCookies["MUSIC_U"])
	return cookieMapToString(merged), renewed, nil
}
