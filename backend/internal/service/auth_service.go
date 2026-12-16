package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/sirupsen/logrus"

	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/redis/go-redis/v9"
)

const (
	sendCodeCooldown = 60 * time.Second
	loginLockTTL     = 15 * time.Minute
	maxLoginFails    = 10
	loginFailTTL     = 15 * time.Minute
	maxAvatarSize    = 5 * 1024 * 1024  // 5MB：2048x2048 webp 约 300KB，留 15 倍余量
	cookieCacheTTL   = 10 * time.Minute // Casdoor session cookie 缓存时间
	// casdoorTokenTTL Casdoor access token 缓存时间
	casdoorTokenTTL = 24 * time.Minute * 60
	// mfaChallengeTTL MFA 二次验证会话有效期
	mfaChallengeTTL = 5 * time.Minute
	// maxMfaFails 单个 MFA 会话允许的失败次数
	maxMfaFails = 5
)

// casdoorTokenKey 登录用户的 Casdoor access token 缓存键
func casdoorTokenKey(userID string) string {
	return "casdoor:token:" + userID
}

// casdoorSessionKey 验证码登录用户的 Casdoor session cookie 缓存键
func casdoorSessionKey(userID string) string {
	return "casdoor:session:" + userID
}

// imageExtByContentType http.DetectContentType 的结果 → 规范扩展名
//
// 只覆盖 Go 能嗅探出来的类型；tiff / avif 嗅探不到，单独在 sniffImageExt 里补魔数。
// 注意这是多个上传路径（头像 / 封面 / 背景图）共用的嗅探表，别在这里收窄格式，
// 各业务自己的白名单放在各自的服务里（见 avatarAllowedExt）。
var imageExtByContentType = map[string]string{
	"image/jpeg":   ".jpg",
	"image/png":    ".png",
	"image/gif":    ".gif",
	"image/webp":   ".webp",
	"image/bmp":    ".bmp",
	"image/x-icon": ".ico",
}

// avatarAllowedExt 头像允许的扩展名。
//
// 刻意比嗅探表窄：SVG 是同源下的脚本载体（内嵌 <script> 即存储型 XSS），
// gif/bmp/ico/tiff 对头像没有意义，一并排除。
var avatarAllowedExt = map[string]struct{}{
	".jpg":  {},
	".png":  {},
	".webp": {},
	".avif": {},
}

// sniffImageExt 按**文件内容**判定图片格式，返回规范扩展名；识别不出返回空串。
func sniffImageExt(data []byte) string {
	if ct := http.DetectContentType(data); ct != "" {
		if ext, ok := imageExtByContentType[ct]; ok {
			return ext
		}
	}
	// Go 的嗅探器不认 ISO-BMFF（avif/heic）与 tiff，这里按魔数补齐
	if len(data) >= 12 {
		if bytes.Equal(data[4:8], []byte("ftyp")) {
			switch string(data[8:12]) {
			case "avif", "avis":
				return ".avif"
			}
		}
	}
	if len(data) >= 4 {
		// II*\0 / MM\0* 都是 tiff 的字节序标记
		if bytes.Equal(data[:4], []byte{'I', 'I', 0x2A, 0x00}) ||
			bytes.Equal(data[:4], []byte{'M', 'M', 0x00, 0x2A}) {
			return ".tiff"
		}
	}
	return ""
}

// isSVG 判断是否为 SVG：Go 的嗅探器把 XML 报成 text/xml，需要看内容里有没有 <svg
//
// 保留为上传拒绝时的判定依据：命中就明确告诉用户「不支持 SVG 头像」，
// 而不是笼统的「格式不支持」。
func isSVG(data []byte) bool {
	head := data
	if len(head) > 512 {
		head = head[:512]
	}
	return strings.Contains(strings.ToLower(string(head)), "<svg")
}

// loginNotifier 登录安全提醒的站内通知发送能力（*NotificationService 实现）
type loginNotifier interface {
	Notify(ctx context.Context, in NotifyInput) error
}

// AuthService 认证业务逻辑
type AuthService struct {
	casdoor         *infrastructure.CasdoorClient
	rdb             *redis.Client
	jwtSecret       string
	jwtTTL          time.Duration
	org             string
	mfaSetupEnabled bool
	loginRisk       *LoginRiskService
	loginNotify     loginNotifier
}

// SetLoginRisk 注入新设备/异地登录提示服务（未注入时不做站内提示）
func (s *AuthService) SetLoginRisk(risk *LoginRiskService) {
	s.loginRisk = risk
}

// SetNotifier 注入站内消息服务（未注入时不发送登录安全提醒）
func (s *AuthService) SetNotifier(n loginNotifier) {
	s.loginNotify = n
}

// NewAuthService 创建 AuthService
func NewAuthService(
	casdoor *infrastructure.CasdoorClient,
	rdb *redis.Client,
	jwtSecret string,
	jwtTTL time.Duration,
	org string,
	mfaSetupEnabled bool,
) *AuthService {
	return &AuthService{
		casdoor:         casdoor,
		rdb:             rdb,
		jwtSecret:       jwtSecret,
		jwtTTL:          jwtTTL,
		org:             org,
		mfaSetupEnabled: mfaSetupEnabled,
	}
}

// JWTSecret 返回 JWT 密钥（供 router 挂载中间件用）
func (s *AuthService) JWTSecret() string {
	return s.jwtSecret
}

// ---- 限流/锁定辅助 ----

func (s *AuthService) checkSendCodeCooldown(ctx context.Context, dest string) error {
	key := "casdoor:sendcode:" + dest
	n, err := s.rdb.Exists(ctx, key).Result()
	if err != nil {
		// Redis出错时fail-closed
		logrus.WithFields(logrus.Fields{"dest": dest, "error": err}).Error("redis check sendcode cooldown failed, fail-closed")
		return ErrSendCodeCooldown
	}
	if n > 0 {
		return ErrSendCodeCooldown
	}
	return nil
}

func (s *AuthService) markSendCodeSent(ctx context.Context, dest string) {
	key := "casdoor:sendcode:" + dest
	_ = s.rdb.Set(ctx, key, 1, sendCodeCooldown).Err()
}

func (s *AuthService) isLoginLocked(ctx context.Context, username string) bool {
	key := "casdoor:loginlock:" + username
	n, err := s.rdb.Exists(ctx, key).Result()
	if err != nil {
		// Redis出错时fail-closed
		logrus.WithFields(logrus.Fields{"username": username, "error": err}).Error("redis check login lock failed, fail-closed")
		return true
	}
	return n > 0
}

func (s *AuthService) recordLoginFail(ctx context.Context, username string) bool {
	key := "casdoor:loginfail:" + username
	count, err := s.rdb.Incr(ctx, key).Result()
	if err != nil {
		return false
	}
	if count == 1 {
		_ = s.rdb.Expire(ctx, key, loginFailTTL).Err()
	}
	if count >= maxLoginFails {
		lockKey := "casdoor:loginlock:" + username
		_ = s.rdb.Set(ctx, lockKey, 1, loginLockTTL).Err()
		_ = s.rdb.Del(ctx, key).Err()
		return true
	}
	return false
}

func (s *AuthService) clearLoginFail(ctx context.Context, username string) {
	_ = s.rdb.Del(ctx, "casdoor:loginfail:"+username).Err()
}

func (s *AuthService) saveCasdoorCookies(ctx context.Context, dest string, cookies []*http.Cookie) {
	if len(cookies) == 0 {
		return
	}
	data, err := json.Marshal(cookies)
	if err != nil {
		logrus.WithField("error", err).Warn("marshal casdoor cookies failed")
		return
	}
	key := "casdoor:cookies:" + dest
	if err := s.rdb.Set(ctx, key, data, cookieCacheTTL).Err(); err != nil {
		logrus.WithField("error", err).Warn("save casdoor cookies failed")
	}
}

func (s *AuthService) loadCasdoorCookies(ctx context.Context, dest string) ([]*http.Cookie, error) {
	key := "casdoor:cookies:" + dest
	data, err := s.rdb.Get(ctx, key).Bytes()
	if err != nil {
		return nil, fmt.Errorf("验证码已失效，请重新发送验证码")
	}
	var cookies []*http.Cookie
	if err := json.Unmarshal(data, &cookies); err != nil {
		return nil, fmt.Errorf("验证码状态异常，请重新发送验证码")
	}
	return cookies, nil
}

func (s *AuthService) clearCasdoorCookies(ctx context.Context, dest string) {
	_ = s.rdb.Del(ctx, "casdoor:cookies:"+dest).Err()
}

// saveCasdoorToken 缓存用户的 Casdoor access token（密码登录走 OAuth 得到）。
func (s *AuthService) saveCasdoorToken(ctx context.Context, userID, token string) {
	if token == "" {
		return
	}
	if err := s.rdb.Set(ctx, casdoorTokenKey(userID), token, casdoorTokenTTL).Err(); err != nil {
		logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("save casdoor token failed")
	}
}

// saveCasdoorSession 缓存登录用户的 Casdoor session cookie（改邮箱/手机号时复用）。
func (s *AuthService) saveCasdoorSession(ctx context.Context, userID string, cookies []*http.Cookie) {
	if len(cookies) == 0 {
		return
	}
	data, err := json.Marshal(cookies)
	if err != nil {
		return
	}
	if err := s.rdb.Set(ctx, casdoorSessionKey(userID), data, casdoorTokenTTL).Err(); err != nil {
		logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("save casdoor session failed")
	}
}

func (s *AuthService) loadCasdoorToken(ctx context.Context, userID string) string {
	token, err := s.rdb.Get(ctx, casdoorTokenKey(userID)).Result()
	if err != nil {
		return ""
	}
	return token
}

func (s *AuthService) loadCasdoorSession(ctx context.Context, userID string) []*http.Cookie {
	data, err := s.rdb.Get(ctx, casdoorSessionKey(userID)).Bytes()
	if err != nil {
		return nil
	}
	var cookies []*http.Cookie
	if err := json.Unmarshal(data, &cookies); err != nil {
		return nil
	}
	return cookies
}

// LoginResult 登录结果。MfaRequired 为 true 时 Token/User 为空，
// 前端需要拿 MfaChallengeID 调用二次验证接口。
type LoginResult struct {
	Token          string       `json:"token,omitempty"`
	User           *UserProfile `json:"user,omitempty"`
	MfaRequired    bool         `json:"mfaRequired,omitempty"`
	MfaChallengeID string       `json:"mfaChallengeId,omitempty"`
	MfaMethods     []MfaMethod  `json:"mfaMethods,omitempty"`
}

// MfaMethod 暴露给前端的 MFA 因子（不含 TOTP secret）
type MfaMethod struct {
	MfaType     string `json:"mfaType"`
	MaskedDest  string `json:"maskedDest,omitempty"`
	IsPreferred bool   `json:"isPreferred,omitempty"`
}

// mfaChallenge 服务端保存的 MFA 二次验证会话
type mfaChallenge struct {
	UserID  string                    `json:"userId"`
	Email   string                    `json:"email"`
	Phone   string                    `json:"phone"`
	Cookies []*http.Cookie            `json:"cookies"`
	Methods []infrastructure.MfaProps `json:"methods"`
	Fails   int                       `json:"fails"`
	Meta    infrastructure.LoginMeta  `json:"meta"`
}

func mfaChallengeKey(id string) string {
	return "auth:mfa:challenge:" + id
}

func newChallengeID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func toMfaMethods(props []infrastructure.MfaProps) []MfaMethod {
	out := make([]MfaMethod, 0, len(props))
	for _, p := range props {
		if p.MfaType == "" {
			continue
		}
		m := MfaMethod{MfaType: p.MfaType, IsPreferred: p.IsPreferred}
		if p.MfaType == "email" || p.MfaType == "sms" {
			m.MaskedDest = p.Secret
		}
		out = append(out, m)
	}
	return out
}

// UserProfile 用户资料
type UserProfile struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
	Avatar      string `json:"avatar"`
	Phone       string `json:"phone,omitempty"`
	IsReviewer  bool   `json:"isReviewer"`
	IsAdmin     bool   `json:"isAdmin"`
}

// Login 密码登录。MFA 用户会先返回 mfaRequired，验证通过后才签发本地 JWT。
func (s *AuthService) Login(ctx context.Context, username, password string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	return s.login(ctx, username, password, false, meta)
}
func (s *AuthService) LoginSkippingMfa(ctx context.Context, username, password string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	return s.login(ctx, username, password, true, meta)
}

func (s *AuthService) login(ctx context.Context, username, password string, skipMfa bool, meta infrastructure.LoginMeta) (*LoginResult, error) {
	if s.isLoginLocked(ctx, username) {
		return nil, ErrAccountLocked
	}

	lr, err := s.casdoor.LoginWithPassword(ctx, username, password, meta)
	if err != nil {
		logrus.WithFields(logrus.Fields{"username": username, "error": err}).Warn("casdoor login failed")
		locked := s.recordLoginFail(ctx, username)
		if locked {
			return nil, ErrAccountLocked
		}
		return nil, ErrInvalidCredentials
	}

	// 密码已通过
	s.clearLoginFail(ctx, username)

	switch lr.State {
	case infrastructure.CasdoorLoginMfaRequired:
		user, uErr := s.resolveUserByIdentifier(ctx, username)
		if uErr != nil {
			return nil, fmt.Errorf("查询登录用户失败: %w", uErr)
		}
		if skipMfa {
			logrus.WithFields(logrus.Fields{
				"username": username,
				"user_id":  s.org + "/" + user.Name,
			}).Info("mfa skipped for third-party login flow")
			return s.completeLogin(ctx, s.org+"/"+user.Name, nil, meta)
		}
		return s.newMfaChallenge(ctx, lr, user, meta)
	case infrastructure.CasdoorLoginMfaSetupRequired:
		if skipMfa {
			// 第三方登录链路不阻塞在「先绑定 MFA」上，否则新注册用户会卡死在绑定页
			user, uErr := s.resolveUserByIdentifier(ctx, username)
			if uErr != nil {
				return nil, fmt.Errorf("查询登录用户失败: %w", uErr)
			}
			logrus.WithField("username", username).Info("mfa setup requirement skipped for third-party login flow")
			return s.completeLogin(ctx, s.org+"/"+user.Name, nil, meta)
		}
		return nil, ErrMfaSetupRequired
	case infrastructure.CasdoorLoginUpdatePassword:
		return nil, ErrPasswordUpdateRequired
	default:
		return s.completeLogin(ctx, lr.UserID, lr.Cookies, meta)
	}
}

// resolveUserByIdentifier 按用户名/邮箱/手机号查用户
func (s *AuthService) resolveUserByIdentifier(ctx context.Context, identifier string) (*infrastructure.CasdoorUser, error) {
	identifier = strings.TrimSpace(identifier)
	if identifier == "" {
		return nil, ErrInvalidCredentials
	}
	if user, err := s.casdoor.GetUserProfile(ctx, identifier); err == nil && user != nil {
		return user, nil
	}
	if strings.Contains(identifier, "@") {
		return s.casdoor.GetUserByEmail(ctx, identifier)
	}
	return s.casdoor.GetUserByPhone(ctx, identifier)
}

// getUserByID 按 org/name 或纯 name 查用户
func (s *AuthService) getUserByID(ctx context.Context, userID string) (*infrastructure.CasdoorUser, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil, ErrInvalidCredentials
	}
	if owner, name, ok := strings.Cut(userID, "/"); ok {
		return s.casdoor.GetUser(ctx, owner, name)
	}
	return s.casdoor.GetUserProfile(ctx, userID)
}

// sessionVersionKey 用户会话版本号的 Redis 键（与鉴权中间件共用同一构造函数）
func sessionVersionKey(userID string) string {
	return pkg.SessionVersionKey(userID)
}

// currentSessionVersion 读取用户当前会话版本；Redis 异常时按 0 处理（不阻断登录）
func (s *AuthService) currentSessionVersion(ctx context.Context, userID string) int64 {
	ver, err := s.rdb.Get(ctx, sessionVersionKey(userID)).Int64()
	if err != nil {
		if !errors.Is(err, redis.Nil) {
			logrus.WithError(err).Warn("read session version failed, fallback to 0")
		}
		return 0
	}
	return ver
}

// RevokeSessions 递增用户会话版本，使该用户已签发的所有 JWT 立即失效。
// 同时清掉 Casdoor 会话/Token 缓存，避免服务端继续以该用户身份访问 Casdoor。
func (s *AuthService) RevokeSessions(ctx context.Context, userID string) error {
	if userID == "" {
		return ErrInvalidInput
	}
	if err := s.rdb.Incr(ctx, sessionVersionKey(userID)).Err(); err != nil {
		return fmt.Errorf("revoke sessions failed: %w", err)
	}
	_ = s.rdb.Del(ctx, casdoorSessionKey(userID), casdoorTokenKey(userID)).Err()
	return nil
}

// ListLoginDevices 账号安全页：当前用户的登录设备列表（currentDeviceID 用于标记本机）
func (s *AuthService) ListLoginDevices(ctx context.Context, userID, currentDeviceID string) ([]LoginDevice, error) {
	if s.loginRisk == nil {
		return []LoginDevice{}, nil
	}
	return s.loginRisk.ListLoginDevices(ctx, userID, currentDeviceID)
}

// RevokeLoginDevice 账号安全页：单独下线一台设备
func (s *AuthService) RevokeLoginDevice(ctx context.Context, userID, deviceID string) error {
	if s.loginRisk == nil {
		return ErrInvalidInput
	}
	return s.loginRisk.RevokeLoginDevice(ctx, userID, deviceID)
}

// completeLogin 查用户、缓存 Casdoor 会话、判定登录风险、签发本地 JWT
func (s *AuthService) completeLogin(ctx context.Context, userID string, cookies []*http.Cookie, meta infrastructure.LoginMeta) (*LoginResult, error) {
	user, err := s.getUserByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("查询登录用户失败: %w", err)
	}

	fullID := s.org + "/" + user.Name
	if strings.Contains(userID, "/") {
		fullID = userID
	}
	if len(cookies) > 0 {
		s.saveCasdoorSession(ctx, fullID, cookies)
	}

	token, err := pkg.SignUserToken(pkg.UserTokenInput{
		Sub:         fullID,
		Name:        user.Name,
		DisplayName: user.DisplayName,
		Email:       user.Email,
		Avatar:      user.Avatar,
		Ver:         s.currentSessionVersion(ctx, fullID),
		Dev:         meta.DeviceID,
	}, s.jwtSecret, s.jwtTTL)
	if err != nil {
		return nil, fmt.Errorf("签发 token 失败: %w", err)
	}

	profile := toUserProfile(user)
	result := &LoginResult{Token: token, User: &profile}

	// 首次登录只记录；新设备/新地点
	if s.loginRisk != nil {
		s.notifySecurityNotices(ctx, fullID, s.loginRisk.Evaluate(ctx, fullID, meta))
	}

	return result, nil
}

// notifySecurityNotices 把新设备/异地登录提醒写入站内消息
func (s *AuthService) notifySecurityNotices(ctx context.Context, userID string, notices []SecurityNotice) {
	if len(notices) == 0 || s.loginNotify == nil {
		return
	}

	username := userID
	if _, name, ok := strings.Cut(userID, "/"); ok && name != "" {
		username = name
	}

	hasDevice, hasLocation := false, false
	for _, n := range notices {
		switch n.Type {
		case "new_device":
			hasDevice = true
		case "new_location":
			hasLocation = true
		}
	}
	title := "检测到您的账号在新设备登录"
	switch {
	case hasDevice && hasLocation:
		title = "检测到您的账号在新设备异地登录"
	case hasLocation:
		title = "检测到您的账号在新地点登录"
	}

	intro := "您的账号刚刚在新设备上完成登录："
	switch {
	case hasDevice && hasLocation:
		intro = "您的账号刚刚在新设备和新地点完成登录："
	case hasLocation:
		intro = "您的账号刚刚在新地点完成登录："
	}

	first := notices[0]
	lines := []string{intro}
	if first.Device != "" {
		lines = append(lines, "设备："+first.Device)
	}
	if first.Location != "" {
		lines = append(lines, "地点："+first.Location)
	}
	if first.IP != "" {
		lines = append(lines, "IP："+first.IP)
	}
	if first.Time != "" {
		if t, err := time.Parse(time.RFC3339, first.Time); err == nil {
			lines = append(lines, "时间："+t.Format("2006-01-02 15:04:05"))
		}
	}
	lines = append(lines, "", "如果这不是你本人的操作，请立即修改密码并退出所有设备。")

	in := NotifyInput{
		Username:    username,
		Type:        model.NotifyTypeSystem,
		Result:      model.NotifyResultLoginSecurity,
		Title:       title,
		Content:     strings.Join(lines, "\n"),
		ActionPath:  "/profile/security",
		ActionLabel: "查看账号安全",
	}

	pkg.GoSafe("login-security-notify", func() {
		c, cancel := pkg.DetachedTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := s.loginNotify.Notify(c, in); err != nil {
			logrus.WithError(err).WithField("username", username).Warn("send login security notification failed")
		}
	})
}

// newMfaChallenge 保存第一次登录的 Casdoor 会话，返回二次验证挑战
func (s *AuthService) newMfaChallenge(ctx context.Context, lr *infrastructure.CasdoorLoginResult, user *infrastructure.CasdoorUser, meta infrastructure.LoginMeta) (*LoginResult, error) {
	id, err := newChallengeID()
	if err != nil {
		return nil, fmt.Errorf("生成 MFA 会话失败: %w", err)
	}

	ch := &mfaChallenge{
		UserID:  s.org + "/" + user.Name,
		Email:   user.Email,
		Phone:   user.Phone,
		Cookies: lr.Cookies,
		Methods: lr.MfaMethods,
		Meta:    meta,
	}
	data, err := json.Marshal(ch)
	if err != nil {
		return nil, fmt.Errorf("序列化 MFA 会话失败: %w", err)
	}
	if err := s.rdb.Set(ctx, mfaChallengeKey(id), data, mfaChallengeTTL).Err(); err != nil {
		return nil, fmt.Errorf("保存 MFA 会话失败: %w", err)
	}

	logrus.WithFields(logrus.Fields{
		"user_id":      ch.UserID,
		"cookie_count": len(lr.Cookies),
	}).Info("mfa challenge created")

	return &LoginResult{
		MfaRequired:    true,
		MfaChallengeID: id,
		MfaMethods:     toMfaMethods(lr.MfaMethods),
	}, nil
}

func (s *AuthService) loadMfaChallenge(ctx context.Context, id string) (*mfaChallenge, error) {
	if id == "" {
		return nil, ErrMfaChallengeExpired
	}
	data, err := s.rdb.Get(ctx, mfaChallengeKey(id)).Bytes()
	if err != nil {
		return nil, ErrMfaChallengeExpired
	}
	var ch mfaChallenge
	if err := json.Unmarshal(data, &ch); err != nil {
		return nil, ErrMfaChallengeExpired
	}
	return &ch, nil
}

func (s *AuthService) saveMfaChallenge(ctx context.Context, id string, ch *mfaChallenge) {
	data, err := json.Marshal(ch)
	if err != nil {
		logrus.WithField("error", err).Error("序列化 MFA 会话失败")
		return
	}
	if err := s.rdb.Set(ctx, mfaChallengeKey(id), data, mfaChallengeTTL).Err(); err != nil {
		logrus.WithField("error", err).Error("保存 MFA 会话失败")
	}
}

func (s *AuthService) deleteMfaChallenge(ctx context.Context, id string) {
	_ = s.rdb.Del(ctx, mfaChallengeKey(id)).Err()
}

func methodAllowed(methods []infrastructure.MfaProps, mfaType string) bool {
	for _, m := range methods {
		if m.MfaType == mfaType {
			return true
		}
	}
	return false
}

// isMfaSessionErr 判断 Casdoor 的失败是否来自 MFA 会话丢失/鉴权问题
func isMfaSessionErr(err error) bool {
	norm := normalizeCasdoorErr(err)
	return errors.Is(norm, errCasdoorMfaSession) || errors.Is(norm, errCasdoorUnauthorized)
}

// verifyTotp 按 Casdoor 的默认参数校验 TOTP：30 秒、6 位、SHA1、前后 1 个窗口
// mapMfaSendErr 把 Casdoor 的发码失败翻译成可识别的错误
func mapMfaSendErr(err error) error {
	norm := normalizeCasdoorErr(err)
	switch {
	case errors.Is(norm, errCasdoorCaptcha):
		return ErrCaptchaFailed
	case errors.Is(norm, errCasdoorRateLimited):
		return ErrSendCodeCooldown
	}
	return fmt.Errorf("发送验证码失败: %w", err)
}

// VerifyMfaLogin 完成第二次验证；如果 Casdoor 还要求其它因子，会继续返回 mfaRequired。
func (s *AuthService) VerifyMfaLogin(ctx context.Context, challengeID, mfaType, passcode, recoveryCode string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	ch, err := s.loadMfaChallenge(ctx, challengeID)
	if err != nil {
		return nil, err
	}
	if ch.Fails >= maxMfaFails {
		s.deleteMfaChallenge(ctx, challengeID)
		return nil, ErrMfaTooManyAttempts
	}
	if !methodAllowed(ch.Methods, mfaType) {
		return nil, ErrMfaMethodUnavailable
	}
	if passcode == "" && recoveryCode == "" {
		return nil, ErrInvalidCode
	}

	lr, err := s.casdoor.VerifyMfaLogin(ctx, ch.Cookies, mfaType, passcode, recoveryCode, meta)
	if err != nil {
		ch.Fails++
		if ch.Fails >= maxMfaFails {
			s.deleteMfaChallenge(ctx, challengeID)
			return nil, ErrMfaTooManyAttempts
		}
		s.saveMfaChallenge(ctx, challengeID, ch)
		if isMfaSessionErr(err) {
			logrus.WithFields(logrus.Fields{
				"challenge_id": challengeID,
				"user_id":      ch.UserID,
				"mfa_type":     mfaType,
				"casdoor_msg":  err.Error(),
			}).Warn("casdoor mfa session lost: check that casdoor keeps casdoor_session_id across requests (sessionProvider / replicas / proxy cookie passthrough)")
			return nil, ErrMfaChallengeExpired
		}
		return nil, ErrInvalidCode
	}

	switch lr.State {
	case infrastructure.CasdoorLoginMfaRequired:
		ch.Cookies = lr.Cookies
		ch.Methods = lr.MfaMethods
		s.saveMfaChallenge(ctx, challengeID, ch)
		return &LoginResult{
			MfaRequired:    true,
			MfaChallengeID: challengeID,
			MfaMethods:     toMfaMethods(lr.MfaMethods),
		}, nil
	case infrastructure.CasdoorLoginMfaSetupRequired:
		s.deleteMfaChallenge(ctx, challengeID)
		return nil, ErrMfaSetupRequired
	case infrastructure.CasdoorLoginUpdatePassword:
		s.deleteMfaChallenge(ctx, challengeID)
		return nil, ErrPasswordUpdateRequired
	default:
		s.deleteMfaChallenge(ctx, challengeID)
		userID := lr.UserID
		if userID == "" {
			userID = ch.UserID
		}
		// 逐字段合并：第二次请求可能只补了 Hints 而没带 X-Device-ID，
		// 整体替换会把这份信息丢掉，导致 MFA 登录的设备名退化
		return s.completeLogin(ctx, userID, lr.Cookies, mergeLoginMeta(meta, ch.Meta))
	}
}

// mergeLoginMeta 以本次请求为准，缺字段时回落到 MFA 首次登录时保存的元信息
func mergeLoginMeta(current, stored infrastructure.LoginMeta) infrastructure.LoginMeta {
	merged := current
	if merged.DeviceID == "" {
		merged.DeviceID = stored.DeviceID
	}
	if merged.ClientIP == "" {
		merged.ClientIP = stored.ClientIP
	}
	if merged.UserAgent == "" {
		merged.UserAgent = stored.UserAgent
	}
	if merged.Hints.Model == "" {
		merged.Hints.Model = stored.Hints.Model
	}
	if merged.Hints.Platform == "" {
		merged.Hints.Platform = stored.Hints.Platform
	}
	if merged.Hints.PlatformVersion == "" {
		merged.Hints.PlatformVersion = stored.Hints.PlatformVersion
	}
	if merged.Hints.Form == "" {
		merged.Hints.Form = stored.Hints.Form
	}
	return merged
}

// SendMfaCode 给当前 MFA 会话发送邮箱/短信验证码
func (s *AuthService) SendMfaCode(ctx context.Context, challengeID, mfaType, captchaType, captchaToken string) error {
	ch, err := s.loadMfaChallenge(ctx, challengeID)
	if err != nil {
		return err
	}
	if !methodAllowed(ch.Methods, mfaType) {
		return ErrMfaMethodUnavailable
	}

	var checkType, dest string
	switch mfaType {
	case "email":
		checkType, dest = "email", ch.Email
	case "sms":
		checkType, dest = "phone", ch.Phone
	default:
		return ErrMfaMethodUnavailable
	}

	if dest == "" {
		user, uErr := s.getUserByID(ctx, ch.UserID)
		if uErr != nil {
			return fmt.Errorf("查询 MFA 用户失败: %w", uErr)
		}
		if checkType == "email" {
			dest = user.Email
			ch.Email = dest
		} else {
			dest = user.Phone
			ch.Phone = dest
		}
	}
	if dest == "" {
		return ErrMfaMethodUnavailable
	}

	cooldownKey := "auth:mfa:send:" + challengeID + ":" + mfaType
	ok, err := s.rdb.SetNX(ctx, cooldownKey, 1, sendCodeCooldown).Result()
	if err != nil {
		return fmt.Errorf("检查发送冷却失败: %w", err)
	}
	if !ok {
		return ErrSendCodeCooldown
	}

	// Casdoor 要求 captchaType 必填；按应用当前配置取值，未配置时用 none
	if captchaType == "" {
		captchaType = "none"
		if data, cErr := s.casdoor.GetCaptcha(ctx); cErr == nil {
			var cfg struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(data, &cfg) == nil && cfg.Type != "" {
				captchaType = cfg.Type
			}
		}
	}

	merged, err := s.casdoor.SendMfaCode(ctx, ch.Cookies, checkType, dest, captchaType, captchaToken)
	if err != nil {
		mapped := mapMfaSendErr(err)
		// Casdoor 已经在限流时，保留冷却键，避免前端连续重试继续打上游
		if !errors.Is(mapped, ErrSendCodeCooldown) {
			_ = s.rdb.Del(ctx, cooldownKey).Err()
		}
		return mapped
	}
	ch.Cookies = merged
	s.saveMfaChallenge(ctx, challengeID, ch)
	return nil
}

// LoginByCode 验证码登录
func (s *AuthService) resolveLoginDest(ctx context.Context, dest string) (string, error) {
	if strings.Contains(dest, "@") {
		return dest, nil
	}
	user, err := s.casdoor.GetUserByPhone(ctx, dest)
	if err != nil {
		return "", err
	}
	if user.Phone != "" {
		return user.Phone, nil
	}
	return toE164(dest), nil
}

func (s *AuthService) LoginByCode(ctx context.Context, dest, code string, meta infrastructure.LoginMeta) (*LoginResult, error) {
	if !strings.Contains(dest, "@") {
		dest = toE164(dest)
	}
	if s.isLoginLocked(ctx, dest) {
		return nil, ErrAccountLocked
	}

	// 传给 Casdoor 的 username 必须与库里存的格式一致
	casdoorDest := dest
	if !strings.Contains(dest, "@") {
		if resolved, rErr := s.resolveLoginDest(ctx, dest); rErr == nil {
			casdoorDest = resolved
		}
	}

	lr, err := s.casdoor.LoginByCode(ctx, casdoorDest, code, meta)
	if err != nil {
		logrus.WithFields(logrus.Fields{"dest": dest, "error": err}).Warn("casdoor login by code failed")
		locked := s.recordLoginFail(ctx, dest)
		if locked {
			return nil, ErrAccountLocked
		}
		return nil, ErrInvalidCredentials
	}

	s.clearLoginFail(ctx, dest)

	switch lr.State {
	case infrastructure.CasdoorLoginMfaRequired:
		user, uErr := s.resolveUserByIdentifier(ctx, casdoorDest)
		if uErr != nil {
			return nil, fmt.Errorf("查询登录用户失败: %w", uErr)
		}
		return s.newMfaChallenge(ctx, lr, user, meta)
	case infrastructure.CasdoorLoginMfaSetupRequired:
		return nil, ErrMfaSetupRequired
	case infrastructure.CasdoorLoginUpdatePassword:
		return nil, ErrPasswordUpdateRequired
	default:
		userID := lr.UserID
		if userID == "" {
			user, uErr := s.resolveUserByIdentifier(ctx, casdoorDest)
			if uErr != nil {
				return nil, fmt.Errorf("查询登录用户失败: %w", uErr)
			}
			userID = s.org + "/" + user.Name
		}
		return s.completeLogin(ctx, userID, lr.Cookies, meta)
	}
}

// RegisterRequest 注册请求
type RegisterRequest struct {
	Username    string `json:"username"`
	Password    string `json:"password"`
	Email       string `json:"email"`
	EmailCode   string `json:"emailCode"`
	Phone       string `json:"phone"`
	Code        string `json:"code"`
	DisplayName string `json:"displayName"`
	// OneClickTicket 一键登录未注册手机号签发的注册票据（凭它免手机验证码）
	OneClickTicket string `json:"oneClickTicket"`
	// CasdoorSignupToken 由 handler 校验注册票据后注入，不接受客户端直接提交
	CasdoorSignupToken string `json:"-"`
}

// validatePassword 本地密码强度校验：长度 8~128，且至少含一个大写字母、一个小写字母和一个数字。
// 只用于注册 / 改密 / 重置密码，登录路径不校验，避免影响使用旧密码的存量账号。
func validatePassword(password string) error {
	n := 0
	hasUpper, hasLower, hasDigit := false, false, false
	for _, r := range password {
		n++
		switch {
		case unicode.IsUpper(r):
			hasUpper = true
		case unicode.IsLower(r):
			hasLower = true
		case unicode.IsDigit(r):
			hasDigit = true
		}
	}
	if n < 8 || n > 128 || !hasUpper || !hasLower || !hasDigit {
		return ErrWeakPassword
	}
	return nil
}

// Register 注册
func (s *AuthService) Register(ctx context.Context, req RegisterRequest) error {
	if err := validatePassword(req.Password); err != nil {
		return err
	}
	phone := toE164(req.Phone)
	if err := s.casdoor.Signup(ctx, infrastructure.SignupRequest{
		Username:            req.Username,
		Password:            req.Password,
		Email:               req.Email,
		EmailCode:           req.EmailCode,
		Phone:               phone,
		PhoneCode:           req.Code,
		DisplayName:         req.DisplayName,
		OneClickSignupToken: req.CasdoorSignupToken,
	}); err != nil {
		logrus.WithFields(logrus.Fields{"username": req.Username, "error": err}).Warn("casdoor signup failed")
		norm := normalizeCasdoorErr(err)
		// 一键注册凭证由 Casdoor 校验；失效时仍按注册票据失效返回，前端据此退回短信验证码注册
		if req.CasdoorSignupToken != "" &&
			strings.Contains(strings.ToLower(err.Error()), "one-click signup token") {
			return ErrOneClickSignupTicketInvalid
		}
		switch {
		case errors.Is(norm, errCasdoorAlreadyExists):
			return ErrUserAlreadyExists
		case errors.Is(norm, errCasdoorInvalidCode):
			return ErrInvalidCode
		case errors.Is(norm, errCasdoorInvalidInput):
			return ErrInvalidInput
		default:
			return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
		}
	}
	return nil
}

// GetCaptcha 获取验证码信息
func (s *AuthService) GetCaptcha(ctx context.Context) (json.RawMessage, error) {
	return s.casdoor.GetCaptcha(ctx)
}

// 检查账号是否存在
func (s *AuthService) CheckUserExists(ctx context.Context, checkType, dest, method string) error {
	var user *infrastructure.CasdoorUser
	var err error
	if checkType == "email" {
		user, err = s.casdoor.GetUserByEmail(ctx, dest)
	} else {
		// GetUserByPhone 内部会自动尝试裸号 / E.164 两种格式，这里不要预加前缀
		user, err = s.casdoor.GetUserByPhone(ctx, dest)
	}
	if method == "login" {
		if err != nil {
			if errors.Is(normalizeCasdoorErr(err), errCasdoorNotFound) {
				return ErrUserNotFound
			}
			return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
		}
	} else { // signup
		if err == nil && user != nil {
			return ErrUserAlreadyExists
		}
	}
	_ = user
	return nil
}

// defaultCountryCode 默认国家区号
const defaultCountryCode = "+86"

// toE164 把手机号补成 E.164 格式（+86xxxxxxxxxxx）。
// 已是 E.164 的原样返回；含非数字字符（说明根本不是手机号）也原样返回，交给上游报错。
func toE164(phone string) string {
	phone = strings.TrimSpace(phone)
	if phone == "" {
		return phone
	}
	if strings.HasPrefix(phone, "+") {
		return phone
	}
	for _, r := range phone {
		if r < '0' || r > '9' {
			return phone
		}
	}
	return defaultCountryCode + phone
}

// 发送验证码。
// dest 若是手机号，会被补成 E.164 格式（Casdoor 只认这种）。
func (s *AuthService) SendVerificationCode(ctx context.Context, checkType, dest, captchaType, captchaToken, method string) error {
	_, _, err := s.sendCodeRaw(ctx, checkType, dest, captchaType, captchaToken, method)
	return err
}

// sendCodeRaw 按给定 dest 发码，返回实际使用的目标地址与 Casdoor 会话 cookie。
// 手机号统一规范成 E.164，调用方必须用返回的 dest 作为后续校验/缓存键，避免格式不一致。
func (s *AuthService) sendCodeRaw(ctx context.Context, checkType, dest, captchaType, captchaToken, method string) (string, []*http.Cookie, error) {
	if err := s.checkSendCodeCooldown(ctx, dest); err != nil {
		return "", nil, err
	}
	if captchaType == "" {
		data, err := s.casdoor.GetCaptcha(ctx)
		if err == nil {
			var c struct {
				Type  string `json:"type"`
				Token string `json:"captchaToken"`
			}
			_ = json.Unmarshal(data, &c)
			if c.Type != "" {
				captchaType = c.Type
				if captchaToken == "" {
					captchaToken = c.Token
				}
			}
		}
	}
	originalDest := dest
	if checkType == "phone" {
		if user, uErr := s.casdoor.GetUserByPhone(ctx, dest); uErr == nil && user.Phone != "" {
			dest = user.Phone
		} else {
			dest = toE164(dest)
		}
	}
	cookies, err := s.casdoor.SendVerificationCode(ctx, checkType, dest, captchaType, captchaToken, method)
	if err != nil {
		logrus.WithFields(logrus.Fields{
			"dest": dest, "input_dest": originalDest,
			"check_type": checkType, "method": method, "error": err,
		}).Warn("casdoor send verification code failed")
		mapped := mapSendCodeErr(err)
		// method=login 时 Casdoor 会用 dest 反查用户；查不到就报 "user does not exist"。
		// 先自己按 dest 查一次：能查到说明账号确实存在，是格式不一致导致上游反查失败。
		if errors.Is(mapped, ErrUserNotFound) && method != "signup" && s.destExists(ctx, checkType, originalDest) {
			logrus.WithFields(logrus.Fields{"dest": dest, "input_dest": originalDest, "check_type": checkType}).Warn("dest exists in casdoor but send-verification-code could not resolve it")
			return "", nil, ErrDestLookupFailed
		}
		return "", nil, mapped
	}
	s.saveCasdoorCookies(ctx, dest, cookies)
	s.markSendCodeSent(ctx, dest)
	return dest, cookies, nil
}

// destExists 确认目标地址在 Casdoor 里确实对应某个用户
func (s *AuthService) destExists(ctx context.Context, checkType, dest string) bool {
	var err error
	if checkType == "phone" {
		_, err = s.casdoor.GetUserByPhone(ctx, dest)
	} else {
		_, err = s.casdoor.GetUserByEmail(ctx, dest)
	}
	return err == nil
}

// mapSendCodeErr 把 Casdoor 的发码失败原因翻译成用户能看懂 / 能处理的提示。
// Casdoor 侧常见失败：未配置短信 provider、用户不存在、人机验证失败、区号缺失。
func mapSendCodeErr(err error) error {
	norm := normalizeCasdoorErr(err)
	switch {
	case errors.Is(norm, errCasdoorProviderSMS):
		return fmt.Errorf("%w: Casdoor 应用尚未配置短信服务，手机验证码暂不可用，请改用邮箱验证", ErrProviderNotConfigured)
	case errors.Is(norm, errCasdoorProviderEmail):
		return fmt.Errorf("%w: Casdoor 应用尚未配置邮件服务，邮箱验证码暂不可用", ErrProviderNotConfigured)
	case errors.Is(norm, errCasdoorNotFound):
		return ErrUserNotFound
	case errors.Is(norm, errCasdoorCaptcha):
		return ErrCaptchaFailed
	case errors.Is(norm, errCasdoorRateLimited):
		return ErrSendCodeCooldown
	case errors.Is(norm, errCasdoorInvalidPhone):
		return ErrInvalidPhone
	}
	return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
}

func (s *AuthService) ForgotPassword(ctx context.Context, dest, code, newPassword string) error {
	if err := validatePassword(newPassword); err != nil {
		return err
	}

	var user *infrastructure.CasdoorUser
	var err error
	// 与发码时的 checkType 保持一致（ResetPassword 页按是否含 @ 判定）
	checkType := "phone"
	if strings.Contains(dest, "@") {
		checkType = "email"
		user, err = s.casdoor.GetUserByEmail(ctx, dest)
	} else {
		dest = toE164(dest)
		user, err = s.casdoor.GetUserByPhone(ctx, dest)
	}
	if err != nil {
		if errors.Is(normalizeCasdoorErr(err), errCasdoorNotFound) {
			logrus.WithField("dest", dest).Warn("forgot password: user not found")
			return ErrUserNotFound
		}
		logrus.WithFields(logrus.Fields{"dest": dest, "error": err}).Warn("casdoor get user failed")
		return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	cookies, err := s.loadCasdoorCookies(ctx, dest)
	if err != nil {
		// cookies 过期或不存在
		return ErrCodeExpired
	}
	updatedCookies, err := s.casdoor.VerifyCode(ctx, checkType, dest, user.Name, code, cookies)
	if err != nil {
		logrus.WithFields(logrus.Fields{"dest": dest, "error": err}).Warn("casdoor verify code failed")
		if errors.Is(normalizeCasdoorErr(err), errCasdoorCodeExpired) {
			return ErrCodeExpired
		}
		return ErrInvalidCode
	}
	if err := s.casdoor.ResetPassword(ctx, user.Owner, user.Name, newPassword, code, updatedCookies); err != nil {
		logrus.WithFields(logrus.Fields{"dest": dest, "error": err}).Warn("casdoor reset password failed")
		return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	s.clearCasdoorCookies(ctx, dest)
	return nil
}

// GetProfile 获取用户资料
func (s *AuthService) GetProfile(ctx context.Context, userID string) (*UserProfile, error) {
	owner, name, err := splitUserID(userID)
	if err != nil {
		return nil, ErrInvalidInput
	}
	user, err := s.casdoor.GetUser(ctx, owner, name)
	if err != nil {
		logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("casdoor get user failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	profile := toUserProfile(user)
	return &profile, nil
}

// UpdateProfileRequest 更新资料请求
type UpdateProfileRequest struct {
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
	Code        string `json:"code"` // 邮箱验证码
	Phone       string `json:"phone"`
	PhoneCode   string `json:"phoneCode"` // 手机验证码
	Avatar      string `json:"avatar"`
}

// UpdateProfile 更新用户资料
func (s *AuthService) UpdateProfile(ctx context.Context, userID string, req UpdateProfileRequest) (*UserProfile, error) {
	owner, name, err := splitUserID(userID)
	if err != nil {
		return nil, ErrInvalidInput
	}

	user, err := s.casdoor.GetUser(ctx, owner, name)
	if err != nil {
		logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("casdoor get user failed")
		return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}

	columns := []string{}
	if req.DisplayName != "" {
		user.DisplayName = req.DisplayName
		columns = append(columns, "displayName")
	}

	// 改邮箱 / 手机号前必须先通过身份验证（凭证 10 分钟有效，用完即失效）
	changingEmail := req.Email != "" && req.Email != user.Email
	changingPhone := req.Phone != "" && toE164(req.Phone) != toE164(user.Phone)
	if changingEmail || changingPhone {
		if _, err := s.RequireIdentity(ctx, userID); err != nil {
			return nil, err
		}
	}

	// 邮箱 / 手机号走 Casdoor 官方 reset-email-or-phone
	accessToken := s.loadCasdoorToken(ctx, userID)
	sessionCookies := s.loadCasdoorSession(ctx, userID)
	if changingEmail || changingPhone {
		if accessToken == "" && len(sessionCookies) == 0 {
			logrus.WithField("user_id", userID).Warn("missing casdoor credential, user needs to re-login")
			return nil, ErrCasdoorCredentialMissing
		}
	}

	// 修改邮箱
	if changingEmail {
		if req.Code == "" {
			return nil, ErrInvalidInput
		}
		if err := s.casdoor.ResetEmailOrPhone(ctx, "email", req.Email, req.Code, accessToken, sessionCookies); err != nil {
			logrus.WithFields(logrus.Fields{"email": req.Email, "error": err}).Warn("casdoor reset email failed")
			return nil, mapResetContactErr(err)
		}
		s.clearCasdoorCookies(ctx, req.Email)
		user.Email = req.Email
		columns = append(columns, "email")
	}
	// 修改手机号
	if changingPhone {
		phone := toE164(req.Phone)
		if req.PhoneCode == "" {
			return nil, ErrInvalidInput
		}
		if err := s.casdoor.ResetEmailOrPhone(ctx, "phone", phone, req.PhoneCode, accessToken, sessionCookies); err != nil {
			logrus.WithFields(logrus.Fields{"phone": phone, "error": err}).Warn("casdoor reset phone failed")
			return nil, mapResetContactErr(err)
		}
		s.clearCasdoorCookies(ctx, phone)
		user.Phone = phone
		columns = append(columns, "phone")
	}
	if req.Avatar != "" {
		user.Avatar = req.Avatar
		columns = append(columns, "avatar")
	}

	// 邮箱/手机号已由 reset-email-orPhone 直接落库，只需把其余字段（昵称/头像）同步过去
	if len(columns) > 0 {
		syncColumns := make([]string, 0, len(columns))
		for _, c := range columns {
			if c != "email" && c != "phone" {
				syncColumns = append(syncColumns, c)
			}
		}
		if len(syncColumns) > 0 {
			if err := s.casdoor.UpdateUser(ctx, user, syncColumns); err != nil {
				logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("casdoor update user failed")
				return nil, fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
			}
		}
	}

	// 联系方式已更新，身份验证凭证立即失效
	if changingEmail || changingPhone {
		s.clearIdentity(ctx, userID)
	}

	// 重新拉取，确保返回的是 Casdoor 里的最新资料
	if changingEmail || changingPhone {
		if fresh, err := s.casdoor.GetUser(ctx, owner, name); err == nil {
			profile := toUserProfile(fresh)
			return &profile, nil
		}
	}
	profile := toUserProfile(user)
	return &profile, nil
}

// mapResetContactErr 把 Casdoor 的错误映射成对用户友好的类型
func mapResetContactErr(err error) error {
	norm := normalizeCasdoorErr(err)
	switch {
	case errors.Is(norm, errCasdoorAlreadyExists):
		return ErrUserAlreadyExists
	case errors.Is(norm, errCasdoorCodeExpired):
		return ErrCodeExpired
	case errors.Is(norm, errCasdoorInvalidInput):
		return ErrInvalidInput
	}
	return ErrInvalidCode
}

// ChangePassword 修改密码。
func (s *AuthService) ChangePassword(ctx context.Context, userID, oldPassword, newPassword string) error {
	owner, name, err := splitUserID(userID)
	if err != nil {
		return ErrInvalidInput
	}
	if err := validatePassword(newPassword); err != nil {
		return err
	}

	if oldPassword != "" {
		// 兼容直传旧密码的调用（前端当前不使用）
		if err := s.casdoor.SetPassword(ctx, owner, name, oldPassword, newPassword); err != nil {
			logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("casdoor set password failed")
			return ErrInvalidCredentials
		}
		s.clearIdentity(ctx, userID)
		return nil
	}

	cred, err := s.RequireIdentity(ctx, userID)
	if err != nil {
		return err
	}
	if cred.Code == "" {
		return ErrIdentityNotVerified
	}
	if err := s.casdoor.ResetPassword(ctx, owner, name, newPassword, cred.Code, cred.Cookies); err != nil {
		logrus.WithFields(logrus.Fields{"user_id": userID, "method": cred.Method, "error": err}).Warn("casdoor reset password failed")
		s.clearIdentity(ctx, userID)
		return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
	}
	s.clearIdentity(ctx, userID)
	return nil
}

// UploadAvatar 上传头像。
func (s *AuthService) UploadAvatar(ctx context.Context, userID string, fileBytes []byte, filename string) (string, error) {
	_, name, err := splitUserID(userID)
	if err != nil {
		return "", ErrInvalidInput
	}

	// 校验文件大小（上限 5MB）
	if int64(len(fileBytes)) > maxAvatarSize {
		return "", ErrAvatarTooLarge
	}

	// 按内容魔数判定格式，再套头像专属白名单（不含 SVG：内嵌脚本 = 存储型 XSS）
	ext := sniffImageExt(fileBytes)
	if _, ok := avatarAllowedExt[ext]; !ok {
		logrus.WithFields(logrus.Fields{
			"user_id":      userID,
			"filename":     filename,
			"content_type": http.DetectContentType(fileBytes),
			"size":         len(fileBytes),
			"ext":          ext,
			"is_svg":       isSVG(fileBytes),
		}).Warn("avatar upload rejected: format not in avatar allowlist")
		return "", ErrAvatarFormatUnsupported
	}

	// 同一用户固定对象名：换头像是覆盖，不会堆积垃圾对象
	storedName := name + ext
	avatarURL, err := s.casdoor.UploadAvatar(ctx, fileBytes, storedName, name)
	if err != nil {
		logrus.WithFields(logrus.Fields{"user_id": userID, "error": err}).Warn("casdoor upload avatar failed")
		return "", mapUploadAvatarErr(err)
	}

	// 写入用户 avatar 字段
	avatarURL = withAvatarVersion(avatarURL)
	if _, err = s.UpdateProfile(ctx, userID, UpdateProfileRequest{Avatar: avatarURL}); err != nil {
		return "", err
	}

	return avatarURL, nil
}

// mapUploadAvatarErr 把 Casdoor 的上传失败翻译成可操作的提示。
func mapUploadAvatarErr(err error) error {
	if errors.Is(normalizeCasdoorErr(err), errCasdoorUnauthorized) {
		logrus.Warn("casdoor rejected avatar upload: the application is not treated as a privileged subject " +
			"(move the Casdoor app to the built-in organization or enable its admin permission)")
		return fmt.Errorf("%w: Casdoor 拒绝了应用身份的头像上传（Unauthorized operation），"+
			"请在 Casdoor 后台把该应用移到 built-in 组织，或在应用编辑页开启管理员权限",
			ErrCasdoorPermissionDenied)
	}
	return fmt.Errorf("%w: %v", ErrUpstreamUnavailable, err)
}

// withAvatarVersion 给头像 URL 追加版本参数。
func withAvatarVersion(avatarURL string) string {
	if avatarURL == "" {
		return avatarURL
	}
	sep := "?"
	if strings.Contains(avatarURL, "?") {
		sep = "&"
	}
	return fmt.Sprintf("%s%sv=%d", avatarURL, sep, time.Now().UnixMilli())
}

// ---- 辅助函数 ----

func splitUserID(userID string) (owner, name string, err error) {
	parts := strings.SplitN(userID, "/", 2)
	if len(parts) != 2 {
		return "", "", errors.New("invalid user id")
	}
	return parts[0], parts[1], nil
}

func toUserProfile(user *infrastructure.CasdoorUser) UserProfile {
	return UserProfile{
		Name:        user.Name,
		DisplayName: user.DisplayName,
		Email:       user.Email,
		Avatar:      user.Avatar,
		Phone:       user.Phone,
	}
}
