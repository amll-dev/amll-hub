package service

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/sirupsen/logrus"

	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
)

// OneClickService 网页「本机号码一键登录」
type OneClickService struct {
	auth    *AuthService
	pnvs    *infrastructure.AliyunPnvsClient
	casdoor *infrastructure.CasdoorClient
	rdb     *redis.Client
	org     string
	// siteURL 站点地址，请求未带 Origin/Referer 时兜底取号页面地址
	siteURL string
}

// NewOneClickService 创建一键登录服务；pnvs 为 nil 表示功能未配置
func NewOneClickService(
	auth *AuthService,
	pnvs *infrastructure.AliyunPnvsClient,
	casdoor *infrastructure.CasdoorClient,
	rdb *redis.Client,
	org string,
	siteURL string,
) *OneClickService {
	return &OneClickService{auth: auth, pnvs: pnvs, casdoor: casdoor, rdb: rdb, org: org, siteURL: siteURL}
}

// Enabled 是否已配置一键登录
func (s *OneClickService) Enabled() bool {
	return s != nil && s.pnvs != nil
}

// allowScript INCR 与 PEXPIRE 原子执行，避免 key 建立后进程中断导致永不过期
var allowScript = redis.NewScript(`
local n = redis.call('INCR', KEYS[1])
if n == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return n
`)

// Allow 固定窗口限流：同一 key 在 window 内最多 limit 次
func (s *OneClickService) Allow(ctx context.Context, key string, limit int64, window time.Duration) bool {
	if s == nil || s.rdb == nil {
		return true
	}
	n, err := allowScript.Run(ctx, s.rdb, []string{key}, window.Milliseconds()).Int64()
	if err != nil {
		// Redis 异常时不阻断登录入口，仅记录日志
		logrus.WithError(err).Warn("one-click rate limit check failed")
		return true
	}
	return n <= limit
}

// AuthToken 获取 H5 取号 SDK 所需的临时凭据；origin 为前端页面来源，
// 为空时回退到站点配置地址（阿里云要求 Url / Origin 必填）
func (s *OneClickService) AuthToken(ctx context.Context, origin string) (*infrastructure.OneClickAuthToken, error) {
	if !s.Enabled() {
		return nil, ErrOneClickDisabled
	}
	if strings.TrimSpace(origin) == "" {
		origin = s.siteURL
	}
	token, err := s.pnvs.GetAuthToken(ctx, origin)
	if err != nil {
		// 凭据失效 / 场景码错误 / 网络异常都属于上游不可用，
		// 带上来源域名一起落日志（只带 host，不带原始 header，避免日志注入）
		host := origin
		if u, parseErr := url.Parse(origin); parseErr == nil && u.Host != "" {
			host = u.Host
		}
		return nil, fmt.Errorf("%w: PNVS GetAuthToken failed (host=%s): %v", ErrUpstreamUnavailable, host, err)
	}
	return token, nil
}

// Login 用 H5 SDK 返回的 spToken 完成登录
func (s *OneClickService) Login(ctx context.Context, spToken string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	if !s.Enabled() {
		return nil, ErrOneClickDisabled
	}
	if strings.TrimSpace(spToken) == "" {
		return nil, ErrOneClickInvalidToken
	}

	accessToken, err := s.casdoor.ExchangeMobileOneClickH5(ctx, spToken)
	if err != nil {
		return nil, classifyOneClickErr(err)
	}

	return s.finishCasdoorLogin(ctx, accessToken, meta)
}

// LoginNative 用 Android/iOS 原生 SDK 返回的运营商 token 完成登录。
// 原生 SDK 自己完成取号，Hub 只负责把 token 转给 Casdoor 的 native grant。
func (s *OneClickService) LoginNative(ctx context.Context, token string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	if s == nil || s.casdoor == nil {
		return nil, ErrOneClickDisabled
	}
	if strings.TrimSpace(token) == "" {
		return nil, ErrOneClickInvalidToken
	}

	accessToken, err := s.casdoor.ExchangeMobileOneClickNative(ctx, token)
	if err != nil {
		return nil, classifyOneClickErr(err)
	}

	return s.finishCasdoorLogin(ctx, accessToken, meta)
}

// finishCasdoorLogin Casdoor 换 token 成功后的公共收尾：查用户、缓存凭证、签本地 JWT
func (s *OneClickService) finishCasdoorLogin(ctx context.Context, accessToken string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	user, err := s.casdoor.GetUserInfo(ctx, accessToken)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	// 一键登录账号可能挂在别的组织下：优先用 userinfo 里的 owner / sub（组织/用户名）
	// 定位用户，避免按配置组织拼出来的 id 查不到人。
	fullID := s.org + "/" + user.Name
	if user.Owner != "" {
		fullID = user.Owner + "/" + user.Name
	} else if user.Sub != "" && strings.Contains(user.Sub, "/") {
		fullID = user.Sub
	}

	// 一键登录走的是 OAuth token 端点，Casdoor 只返回 access token，不会下发
	// 会话 Cookie。这里把 access token 缓存下来，供改邮箱/手机号等需要用户身份的接口使用。
	s.auth.saveCasdoorToken(ctx, fullID, accessToken)

	result, err := s.auth.completeLogin(ctx, fullID, nil, meta)
	if err == nil {
		return result, nil
	}
	if !errors.Is(err, infrastructure.ErrCasdoorUserNotFound) {
		// 收尾失败的原始错误只落日志，接口侧仍按既有约定返回脱敏提示
		logrus.WithFields(logrus.Fields{
			"user_id":       fullID,
			"userinfo_name": user.Name,
			"userinfo_sub":  user.Sub,
		}).WithError(err).Warn("one-click login finish failed")
		return nil, err
	}

	// userinfo 的 name 可能不是账号名（显示名 / 手机号 / 带组织前缀的 id），
	// 按它查不到人时再兜底解析一次，唯一命中才采用，避免登录到错误账号。
	if resolved := s.resolveOneClickUser(ctx, user.Name); resolved != nil {
		resolvedID := resolved.Owner + "/" + resolved.Name
		logrus.WithFields(logrus.Fields{
			"userinfo_name": user.Name,
			"resolved_id":   resolvedID,
		}).Info("one-click login user resolved by identifier")
		s.auth.saveCasdoorToken(ctx, resolvedID, accessToken)
		if r, rErr := s.auth.completeLogin(ctx, resolvedID, nil, meta); rErr == nil {
			return r, nil
		} else {
			err = rErr
			fullID = resolvedID
		}
	}

	logrus.WithFields(logrus.Fields{
		"user_id":       fullID,
		"userinfo_name": user.Name,
		"userinfo_sub":  user.Sub,
	}).WithError(err).Warn("one-click login finish failed")
	if errors.Is(err, infrastructure.ErrCasdoorUserNotFound) {
		return nil, ErrOneClickUserNotFound
	}
	return nil, err
}

// resolveOneClickUser 用 userinfo 里的标识兜底查找用户：
// 先按手机号精确查，再按用户名/显示名搜索，只有唯一命中才返回。
func (s *OneClickService) resolveOneClickUser(ctx context.Context, identifier string) *infrastructure.CasdoorUser {
	identifier = strings.TrimSpace(identifier)
	if identifier == "" {
		return nil
	}
	if user, err := s.casdoor.GetUserByPhone(ctx, identifier); err == nil && user != nil {
		return user
	}
	users, err := s.casdoor.SearchUsers(ctx, identifier, 5)
	if err != nil || len(users) != 1 {
		return nil
	}
	return &users[0]
}

// classifyOneClickErr 把 Casdoor token 端点的错误映射成前端可区分的业务错误
func classifyOneClickErr(err error) error {
	var oauthErr *infrastructure.CasdoorOAuthError
	if !errors.As(err, &oauthErr) {
		return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	// Casdoor 侧的错误描述里常含真实原因（如运营商 AccessKey 失效），先落日志便于排查
	logrus.WithFields(logrus.Fields{
		"error":       oauthErr.Code,
		"description": oauthErr.Description,
	}).Warn("one-click login rejected by casdoor")

	desc := strings.ToLower(oauthErr.Code + " " + oauthErr.Description)
	switch {
	case strings.Contains(desc, "mfa") || strings.Contains(desc, "multi-factor"):
		return ErrOneClickMfaRequired
	case strings.Contains(desc, "does not exist"),
		strings.Contains(desc, "not allow"),
		strings.Contains(desc, "sign up"),
		strings.Contains(desc, "signup"):
		return ErrOneClickUserNotFound
	default:
		return ErrOneClickInvalidToken
	}
}
