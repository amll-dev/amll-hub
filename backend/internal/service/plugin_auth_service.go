package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/amll-dev/amll-hub/backend/internal/model"
	"github.com/amll-dev/amll-hub/backend/internal/repository"
	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

// 插件授权权限
const (
	PluginScopeProfileRead  = "profile:read"
	PluginScopeLyricsSearch = "lyrics:search"
	PluginScopeLyricsSubmit = "lyrics:submit"
)

// 插件设备码授权状态
const (
	PluginAuthStatusPending  = "pending"
	PluginAuthStatusApproved = "approved"
	PluginAuthStatusDenied   = "denied"
	PluginAuthStatusExpired  = "expired"
)

const (
	// pluginAuthDeviceTTL 设备码 / 用户码有效期
	pluginAuthDeviceTTL = 10 * time.Minute
	// pluginAuthPollInterval 插件轮询间隔（秒）
	pluginAuthPollInterval = 5
	// pluginAuthTokenPrefix 插件令牌前缀，便于识别与检索
	pluginAuthTokenPrefix = "ahp_"
	// pluginAuthRedisPrefix Redis 键前缀
	pluginAuthRedisPrefix = "pluginauth:"
	// pluginAuthLockTTL 授权/拒绝状态切换的短期互斥锁
	pluginAuthLockTTL = 15 * time.Second
	// pluginAuthTouchInterval 最近使用时间的更新节流间隔
	pluginAuthTouchInterval = time.Minute
	// pluginAuthDefaultSiteURL SITE_URL 未配置时的兜底站点地址
	pluginAuthDefaultSiteURL = "https://amllhub.bikonoo.com"
	// pluginAuthUserCodeCharset 用户码字符集（去除易混淆的 I/O/0/1）
	pluginAuthUserCodeCharset = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	pluginAuthUserCodeLength  = 8
)

var pluginAuthPluginIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,63}$`)

// PluginScope 权限说明（授权页与安全中心共用）
type PluginScope struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
}

// pluginAuthScopes 支持的权限清单（顺序即展示顺序）
var pluginAuthScopes = []PluginScope{
	{
		ID:          PluginScopeProfileRead,
		Title:       "读取账号资料",
		Description: "读取你的 AMLL Hub 账号基本资料（用户名、昵称、头像）",
	},
	{
		ID:          PluginScopeLyricsSearch,
		Title:       "搜索与获取歌词",
		Description: "搜索 AMLL Hub 词库并读取歌词内容，用于导入到 AMLL TTML Tool",
	},
	{
		ID:          PluginScopeLyricsSubmit,
		Title:       "投稿歌词",
		Description: "以你的名义上传 TTML 并创建歌词投稿，投稿会显示在你的创作中心",
	},
}

// ScopeInfos 把权限 ID 列表转换为带标题与说明的权限信息（按固定顺序，忽略未知 ID）
func ScopeInfos(ids []string) []PluginScope {
	want := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		want[strings.TrimSpace(id)] = struct{}{}
	}
	out := make([]PluginScope, 0, len(ids))
	for _, scope := range pluginAuthScopes {
		if _, ok := want[scope.ID]; ok {
			out = append(out, scope)
		}
	}
	return out
}

// normalizePluginScopes 校验并去重权限列表，按固定顺序返回
func normalizePluginScopes(raw []string) ([]string, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	known := make(map[string]struct{}, len(pluginAuthScopes))
	for _, scope := range pluginAuthScopes {
		known[scope.ID] = struct{}{}
	}
	seen := make(map[string]struct{}, len(raw))
	for _, item := range raw {
		id := strings.TrimSpace(item)
		if _, ok := known[id]; !ok {
			return nil, false
		}
		seen[id] = struct{}{}
	}
	if len(seen) == 0 {
		return nil, false
	}
	out := make([]string, 0, len(seen))
	for _, scope := range pluginAuthScopes {
		if _, ok := seen[scope.ID]; ok {
			out = append(out, scope.ID)
		}
	}
	return out, true
}

// PluginAuthUser 插件授权关联的账号信息
type PluginAuthUser struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Avatar      string `json:"avatar,omitempty"`
}

// PluginDeviceState Redis 中保存的设备码授权状态
type PluginDeviceState struct {
	Status          string    `json:"status"`
	PluginID        string    `json:"pluginId"`
	PluginName      string    `json:"pluginName"`
	PluginVersion   string    `json:"pluginVersion,omitempty"`
	Scopes          []string  `json:"scopes"`
	UserCode        string    `json:"userCode"`
	CreatedAt       time.Time `json:"createdAt"`
	AuthorizationID int64     `json:"authorizationId,omitempty"`
	// Token 仅在 approved 后、插件取走前短暂存在于 Redis，取走即删
	Token string          `json:"token,omitempty"`
	User  *PluginAuthUser `json:"user,omitempty"`
}

// StartDeviceInput 插件发起设备码授权
type StartDeviceInput struct {
	PluginID      string
	PluginName    string
	PluginVersion string
	Scopes        []string
}

// StartDeviceResult 发起授权返回给插件的信息
type StartDeviceResult struct {
	DeviceCode      string `json:"deviceCode"`
	UserCode        string `json:"userCode"`
	VerificationURL string `json:"verificationUrl"`
	ExpiresIn       int    `json:"expiresIn"`
	Interval        int    `json:"interval"`
}

// PluginDeviceInfo 授权页查询到的授权请求信息（不包含令牌与用户资料）
type PluginDeviceInfo struct {
	Status        string        `json:"status"`
	PluginID      string        `json:"pluginId,omitempty"`
	PluginName    string        `json:"pluginName,omitempty"`
	PluginVersion string        `json:"pluginVersion,omitempty"`
	Scopes        []PluginScope `json:"scopes,omitempty"`
	UserCode      string        `json:"userCode,omitempty"`
}

// DevicePollResult 插件轮询授权状态的结果
type DevicePollResult struct {
	Status          string          `json:"status"`
	Token           string          `json:"token,omitempty"`
	AuthorizationID int64           `json:"authorizationId,omitempty"`
	User            *PluginAuthUser `json:"user,omitempty"`
	Scopes          []PluginScope   `json:"scopes,omitempty"`
}

// ApproveDeviceResult 授权确认后的返回
type ApproveDeviceResult struct {
	Status          string        `json:"status"`
	AuthorizationID int64         `json:"authorizationId"`
	PluginName      string        `json:"pluginName"`
	Scopes          []PluginScope `json:"scopes"`
}

// PluginAuthorizationView 安全中心列表项
type PluginAuthorizationView struct {
	ID            int64         `json:"id"`
	PluginID      string        `json:"pluginId"`
	PluginName    string        `json:"pluginName"`
	PluginVersion string        `json:"pluginVersion,omitempty"`
	Scopes        []PluginScope `json:"scopes"`
	CreatedAt     time.Time     `json:"createdAt"`
	LastUsedAt    *time.Time    `json:"lastUsedAt"`
}

// PluginTokenIdentity 插件令牌校验通过后的身份信息
type PluginTokenIdentity struct {
	AuthorizationID int64
	PluginID        string
	PluginName      string
	PluginVersion   string
	Scopes          []string
	UserID          string
	UserName        string
	DisplayName     string
	Avatar          string
	CreatedAt       time.Time
	LastUsedAt      *time.Time
}

// pluginDeviceStore 设备码状态的存储抽象（生产为 Redis，单测可替换为内存实现）
type pluginDeviceStore interface {
	SetDevice(ctx context.Context, deviceKey string, state *PluginDeviceState, ttl time.Duration) error
	GetDevice(ctx context.Context, deviceKey string) (*PluginDeviceState, error)
	DeleteDevice(ctx context.Context, deviceKey string) error
	SetCode(ctx context.Context, userCode, deviceKey string, ttl time.Duration) error
	ResolveCode(ctx context.Context, userCode string) (string, error)
	DeleteCode(ctx context.Context, userCode string) error
	Lock(ctx context.Context, deviceKey string, ttl time.Duration) (bool, error)
	Unlock(ctx context.Context, deviceKey string)
}

type redisPluginDeviceStore struct {
	rdb *redis.Client
}

func newRedisPluginDeviceStore(rdb *redis.Client) *redisPluginDeviceStore {
	return &redisPluginDeviceStore{rdb: rdb}
}

func pluginAuthDeviceRedisKey(deviceKey string) string {
	return pluginAuthRedisPrefix + "device:" + deviceKey
}

func pluginAuthCodeRedisKey(userCode string) string {
	return pluginAuthRedisPrefix + "code:" + userCode
}

func pluginAuthLockRedisKey(deviceKey string) string {
	return pluginAuthRedisPrefix + "lock:" + deviceKey
}

func (s *redisPluginDeviceStore) SetDevice(ctx context.Context, deviceKey string, state *PluginDeviceState, ttl time.Duration) error {
	if s.rdb == nil {
		return errors.New("redis unavailable")
	}
	payload, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return s.rdb.Set(ctx, pluginAuthDeviceRedisKey(deviceKey), payload, ttl).Err()
}

func (s *redisPluginDeviceStore) GetDevice(ctx context.Context, deviceKey string) (*PluginDeviceState, error) {
	if s.rdb == nil {
		return nil, errors.New("redis unavailable")
	}
	raw, err := s.rdb.Get(ctx, pluginAuthDeviceRedisKey(deviceKey)).Bytes()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var state PluginDeviceState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, err
	}
	return &state, nil
}

func (s *redisPluginDeviceStore) DeleteDevice(ctx context.Context, deviceKey string) error {
	if s.rdb == nil {
		return nil
	}
	return s.rdb.Del(ctx, pluginAuthDeviceRedisKey(deviceKey)).Err()
}

func (s *redisPluginDeviceStore) SetCode(ctx context.Context, userCode, deviceKey string, ttl time.Duration) error {
	if s.rdb == nil {
		return errors.New("redis unavailable")
	}
	return s.rdb.Set(ctx, pluginAuthCodeRedisKey(userCode), deviceKey, ttl).Err()
}

func (s *redisPluginDeviceStore) ResolveCode(ctx context.Context, userCode string) (string, error) {
	if s.rdb == nil {
		return "", errors.New("redis unavailable")
	}
	key, err := s.rdb.Get(ctx, pluginAuthCodeRedisKey(userCode)).Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return key, nil
}

func (s *redisPluginDeviceStore) DeleteCode(ctx context.Context, userCode string) error {
	if s.rdb == nil {
		return nil
	}
	return s.rdb.Del(ctx, pluginAuthCodeRedisKey(userCode)).Err()
}

func (s *redisPluginDeviceStore) Lock(ctx context.Context, deviceKey string, ttl time.Duration) (bool, error) {
	if s.rdb == nil {
		return true, nil
	}
	ok, err := s.rdb.SetNX(ctx, pluginAuthLockRedisKey(deviceKey), "1", ttl).Result()
	if err != nil {
		return false, err
	}
	return ok, nil
}

func (s *redisPluginDeviceStore) Unlock(ctx context.Context, deviceKey string) {
	if s.rdb == nil {
		return
	}
	_ = s.rdb.Del(ctx, pluginAuthLockRedisKey(deviceKey)).Err()
}

// pluginAuthRepository 授权记录的仓储抽象
type pluginAuthRepository interface {
	Create(ctx context.Context, auth *model.PluginAuthorization) error
	GetActiveByTokenHash(ctx context.Context, tokenHash string) (*model.PluginAuthorization, error)
	TouchLastUsed(ctx context.Context, id int64, at time.Time) error
	ListActiveByUser(ctx context.Context, userID string) ([]model.PluginAuthorization, error)
	Revoke(ctx context.Context, id int64, userID string, at time.Time) (bool, error)
	RevokeByID(ctx context.Context, id int64, at time.Time) (bool, error)
}

// PluginAuthRegistry 校验发起授权的插件是否已在插件商店登记（可为空，仅测试/降级场景跳过）
type PluginAuthRegistry interface {
	VerifyPluginForAuthorization(ctx context.Context, pluginID, pluginName, pluginVersion string) error
}

// PluginAuthService 外部插件设备码授权服务
type PluginAuthService struct {
	repo     pluginAuthRepository
	store    pluginDeviceStore
	registry PluginAuthRegistry
	siteURL  string
	now      func() time.Time
}

// NewPluginAuthService 创建插件授权服务
func NewPluginAuthService(repo *repository.PluginAuthRepo, rdb *redis.Client, siteURL string) *PluginAuthService {
	return newPluginAuthServiceWithDeps(repo, newRedisPluginDeviceStore(rdb), siteURL)
}

func newPluginAuthServiceWithDeps(repo pluginAuthRepository, store pluginDeviceStore, siteURL string) *PluginAuthService {
	site := strings.TrimRight(strings.TrimSpace(siteURL), "/")
	if site == "" {
		site = pluginAuthDefaultSiteURL
	}
	return &PluginAuthService{
		repo:    repo,
		store:   store,
		siteURL: site,
		now:     func() time.Time { return time.Now().UTC() },
	}
}

// SetRegistry 注入插件商店登记校验器
func (s *PluginAuthService) SetRegistry(registry PluginAuthRegistry) {
	s.registry = registry
}

// hashPluginAuthSecret 对设备码 / 令牌做 SHA-256 十六进制摘要
func hashPluginAuthSecret(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func generatePluginAuthRandom(bytesLen int) (string, error) {
	buf := make([]byte, bytesLen)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// generatePluginUserCode 生成 8 位用户码（无连字符）
func generatePluginUserCode() (string, error) {
	buf := make([]byte, pluginAuthUserCodeLength)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	out := make([]byte, pluginAuthUserCodeLength)
	for i, b := range buf {
		// 字符集长度为 32，256 % 32 == 0，取模无偏
		out[i] = pluginAuthUserCodeCharset[int(b)%len(pluginAuthUserCodeCharset)]
	}
	return string(out), nil
}

// formatPluginUserCode 把 8 位用户码格式化为 XXXX-XXXX 展示
func formatPluginUserCode(code string) string {
	if len(code) != pluginAuthUserCodeLength {
		return code
	}
	return code[:4] + "-" + code[4:]
}

// normalizePluginUserCode 归一化用户输入的用户码，去除空白与连字符并校验字符集
func normalizePluginUserCode(raw string) (string, bool) {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(raw)) {
		if r == '-' || r == ' ' || r == '\t' || r == '\u3000' {
			continue
		}
		if !strings.ContainsRune(pluginAuthUserCodeCharset, r) {
			return "", false
		}
		b.WriteRune(r)
	}
	code := b.String()
	if len(code) != pluginAuthUserCodeLength {
		return "", false
	}
	return code, true
}

func generatePluginToken() (string, error) {
	body, err := generatePluginAuthRandom(32)
	if err != nil {
		return "", err
	}
	return pluginAuthTokenPrefix + body, nil
}

// StartDevice 插件发起设备码授权，返回设备码与用户访问的授权页地址
func (s *PluginAuthService) StartDevice(ctx context.Context, in StartDeviceInput) (*StartDeviceResult, error) {
	pluginID := strings.TrimSpace(in.PluginID)
	pluginName := strings.TrimSpace(in.PluginName)
	pluginVersion := strings.TrimSpace(in.PluginVersion)
	if !pluginAuthPluginIDPattern.MatchString(pluginID) {
		return nil, ErrInvalidInput
	}
	if pluginName == "" || utf8.RuneCountInString(pluginName) > 64 {
		return nil, ErrInvalidInput
	}
	if utf8.RuneCountInString(pluginVersion) > 32 {
		return nil, ErrInvalidInput
	}
	scopes, ok := normalizePluginScopes(in.Scopes)
	if !ok {
		return nil, ErrInvalidInput
	}
	if s.registry != nil {
		if err := s.registry.VerifyPluginForAuthorization(ctx, pluginID, pluginName, pluginVersion); err != nil {
			return nil, err
		}
	}

	deviceCode, err := generatePluginAuthRandom(32)
	if err != nil {
		return nil, fmt.Errorf("generate device code: %w", err)
	}
	plainCode, err := generatePluginUserCode()
	if err != nil {
		return nil, fmt.Errorf("generate user code: %w", err)
	}
	userCode := formatPluginUserCode(plainCode)
	deviceKey := hashPluginAuthSecret(deviceCode)

	state := &PluginDeviceState{
		Status:        PluginAuthStatusPending,
		PluginID:      pluginID,
		PluginName:    pluginName,
		PluginVersion: pluginVersion,
		Scopes:        scopes,
		UserCode:      userCode,
		CreatedAt:     s.now(),
	}
	if err := s.store.SetDevice(ctx, deviceKey, state, pluginAuthDeviceTTL); err != nil {
		logrus.WithError(err).Warn("plugin auth: save device state failed")
		return nil, fmt.Errorf("%w: 保存授权请求失败", ErrUpstreamUnavailable)
	}
	if err := s.store.SetCode(ctx, plainCode, deviceKey, pluginAuthDeviceTTL); err != nil {
		_ = s.store.DeleteDevice(ctx, deviceKey)
		logrus.WithError(err).Warn("plugin auth: save user code failed")
		return nil, fmt.Errorf("%w: 保存授权码失败", ErrUpstreamUnavailable)
	}

	return &StartDeviceResult{
		DeviceCode:      deviceCode,
		UserCode:        userCode,
		VerificationURL: s.siteURL + "/plugin-auth?code=" + url.QueryEscape(userCode),
		ExpiresIn:       int(pluginAuthDeviceTTL.Seconds()),
		Interval:        pluginAuthPollInterval,
	}, nil
}

// resolveDeviceByCode 按用户码解析设备状态；已过期或不存在返回 (空, 空, nil, nil)
func (s *PluginAuthService) resolveDeviceByCode(ctx context.Context, rawCode string) (deviceKey, plainCode string, state *PluginDeviceState, err error) {
	normalized, ok := normalizePluginUserCode(rawCode)
	if !ok {
		return "", "", nil, nil
	}
	deviceKey, err = s.store.ResolveCode(ctx, normalized)
	if err != nil {
		return "", "", nil, fmt.Errorf("%w: 查询授权请求失败", ErrUpstreamUnavailable)
	}
	if deviceKey == "" {
		return "", "", nil, nil
	}
	state, err = s.store.GetDevice(ctx, deviceKey)
	if err != nil {
		return "", "", nil, fmt.Errorf("%w: 读取授权请求失败", ErrUpstreamUnavailable)
	}
	if state == nil {
		return "", "", nil, nil
	}
	return deviceKey, normalized, state, nil
}

// GetDevice 授权页按用户码查询授权请求详情
func (s *PluginAuthService) GetDevice(ctx context.Context, rawCode string) (*PluginDeviceInfo, error) {
	_, _, state, err := s.resolveDeviceByCode(ctx, rawCode)
	if err != nil {
		return nil, err
	}
	if state == nil {
		return &PluginDeviceInfo{Status: PluginAuthStatusExpired}, nil
	}
	return &PluginDeviceInfo{
		Status:        state.Status,
		PluginID:      state.PluginID,
		PluginName:    state.PluginName,
		PluginVersion: state.PluginVersion,
		Scopes:        ScopeInfos(state.Scopes),
		UserCode:      state.UserCode,
	}, nil
}

// PollDevice 插件轮询授权结果；approved 时一次性下发令牌并销毁设备码
func (s *PluginAuthService) PollDevice(ctx context.Context, deviceCode string) (*DevicePollResult, error) {
	deviceCode = strings.TrimSpace(deviceCode)
	if deviceCode == "" || len(deviceCode) > 256 {
		return &DevicePollResult{Status: PluginAuthStatusExpired}, nil
	}
	deviceKey := hashPluginAuthSecret(deviceCode)
	state, err := s.store.GetDevice(ctx, deviceKey)
	if err != nil {
		logrus.WithError(err).Warn("plugin auth: read poll state failed")
		return nil, fmt.Errorf("%w: 读取授权状态失败", ErrUpstreamUnavailable)
	}
	if state == nil {
		return &DevicePollResult{Status: PluginAuthStatusExpired}, nil
	}

	cleanup := func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = s.store.DeleteDevice(cleanupCtx, deviceKey)
		if plain, ok := normalizePluginUserCode(state.UserCode); ok {
			_ = s.store.DeleteCode(cleanupCtx, plain)
		}
	}

	switch state.Status {
	case PluginAuthStatusPending:
		return &DevicePollResult{Status: PluginAuthStatusPending}, nil
	case PluginAuthStatusDenied:
		cleanup()
		return &DevicePollResult{Status: PluginAuthStatusDenied}, nil
	case PluginAuthStatusApproved:
		if state.Token == "" || state.AuthorizationID == 0 {
			cleanup()
			return &DevicePollResult{Status: PluginAuthStatusExpired}, nil
		}
		cleanup()
		return &DevicePollResult{
			Status:          PluginAuthStatusApproved,
			Token:           state.Token,
			AuthorizationID: state.AuthorizationID,
			User:            state.User,
			Scopes:          ScopeInfos(state.Scopes),
		}, nil
	default:
		cleanup()
		return &DevicePollResult{Status: PluginAuthStatusExpired}, nil
	}
}

// ApproveDevice 已登录用户在授权页确认授权，签发长期插件令牌
func (s *PluginAuthService) ApproveDevice(ctx context.Context, rawCode string, userID string, user PluginAuthUser) (*ApproveDeviceResult, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(user.Name) == "" {
		return nil, ErrInvalidInput
	}
	deviceKey, _, state, err := s.resolveDeviceByCode(ctx, rawCode)
	if err != nil {
		return nil, err
	}
	if state == nil {
		return nil, ErrPluginAuthCodeExpired
	}
	if state.Status != PluginAuthStatusPending {
		return nil, ErrPluginAuthCodeHandled
	}
	locked, err := s.store.Lock(ctx, deviceKey, pluginAuthLockTTL)
	if err != nil {
		logrus.WithError(err).Warn("plugin auth: acquire approve lock failed")
		return nil, fmt.Errorf("%w: 处理授权请求失败", ErrUpstreamUnavailable)
	}
	if !locked {
		return nil, ErrPluginAuthCodeHandled
	}
	defer func() {
		unlockCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		s.store.Unlock(unlockCtx, deviceKey)
	}()

	// 加锁后重读，避免并发重复授权
	state, err = s.store.GetDevice(ctx, deviceKey)
	if err != nil {
		logrus.WithError(err).Warn("plugin auth: reload state failed")
		return nil, fmt.Errorf("%w: 读取授权请求失败", ErrUpstreamUnavailable)
	}
	if state == nil {
		return nil, ErrPluginAuthCodeExpired
	}
	if state.Status != PluginAuthStatusPending {
		return nil, ErrPluginAuthCodeHandled
	}

	token, err := generatePluginToken()
	if err != nil {
		return nil, fmt.Errorf("generate plugin token: %w", err)
	}
	now := s.now()
	auth := &model.PluginAuthorization{
		UserID:        userID,
		UserName:      strings.TrimSpace(user.Name),
		DisplayName:   strings.TrimSpace(user.DisplayName),
		Avatar:        strings.TrimSpace(user.Avatar),
		PluginID:      state.PluginID,
		PluginName:    state.PluginName,
		PluginVersion: state.PluginVersion,
		Scopes:        strings.Join(state.Scopes, ","),
		TokenHash:     hashPluginAuthSecret(token),
		CreatedAt:     now,
	}
	if err := s.repo.Create(ctx, auth); err != nil {
		logrus.WithError(err).Error("plugin auth: create authorization failed")
		return nil, fmt.Errorf("save plugin authorization: %w", err)
	}
	if auth.ID == 0 {
		return nil, errors.New("save plugin authorization: missing id")
	}

	state.Status = PluginAuthStatusApproved
	state.AuthorizationID = auth.ID
	state.Token = token
	state.User = &PluginAuthUser{
		Name:        auth.UserName,
		DisplayName: auth.DisplayName,
		Avatar:      auth.Avatar,
	}
	if err := s.store.SetDevice(ctx, deviceKey, state, pluginAuthDeviceTTL); err != nil {
		logrus.WithError(err).Warn("plugin auth: save approved state failed")
		// 状态没写进去，插件永远拿不到令牌；撤销刚创建的记录避免留下无效授权
		if _, revokeErr := s.repo.RevokeByID(ctx, auth.ID, now); revokeErr != nil {
			logrus.WithError(revokeErr).Warn("plugin auth: rollback authorization failed")
		}
		return nil, fmt.Errorf("%w: 保存授权结果失败", ErrUpstreamUnavailable)
	}

	return &ApproveDeviceResult{
		Status:          PluginAuthStatusApproved,
		AuthorizationID: auth.ID,
		PluginName:      auth.PluginName,
		Scopes:          ScopeInfos(state.Scopes),
	}, nil
}

// DenyDevice 已登录用户在授权页拒绝授权
func (s *PluginAuthService) DenyDevice(ctx context.Context, rawCode string) error {
	deviceKey, _, state, err := s.resolveDeviceByCode(ctx, rawCode)
	if err != nil {
		return err
	}
	if state == nil {
		return ErrPluginAuthCodeExpired
	}
	if state.Status != PluginAuthStatusPending {
		return ErrPluginAuthCodeHandled
	}
	locked, err := s.store.Lock(ctx, deviceKey, pluginAuthLockTTL)
	if err != nil {
		logrus.WithError(err).Warn("plugin auth: acquire deny lock failed")
		return fmt.Errorf("%w: 处理授权请求失败", ErrUpstreamUnavailable)
	}
	if !locked {
		return ErrPluginAuthCodeHandled
	}
	defer func() {
		unlockCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		s.store.Unlock(unlockCtx, deviceKey)
	}()

	state, err = s.store.GetDevice(ctx, deviceKey)
	if err != nil {
		logrus.WithError(err).Warn("plugin auth: reload state failed")
		return fmt.Errorf("%w: 读取授权请求失败", ErrUpstreamUnavailable)
	}
	if state == nil {
		return ErrPluginAuthCodeExpired
	}
	if state.Status != PluginAuthStatusPending {
		return ErrPluginAuthCodeHandled
	}
	state.Status = PluginAuthStatusDenied
	if err := s.store.SetDevice(ctx, deviceKey, state, pluginAuthDeviceTTL); err != nil {
		logrus.WithError(err).Warn("plugin auth: save denied state failed")
		return fmt.Errorf("%w: 保存授权结果失败", ErrUpstreamUnavailable)
	}
	return nil
}

// ListAuthorizations 列出用户当前有效的插件授权
func (s *PluginAuthService) ListAuthorizations(ctx context.Context, userID string) ([]PluginAuthorizationView, error) {
	rows, err := s.repo.ListActiveByUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]PluginAuthorizationView, 0, len(rows))
	for _, row := range rows {
		scopes := make([]string, 0, 3)
		for _, id := range strings.Split(row.Scopes, ",") {
			if trimmed := strings.TrimSpace(id); trimmed != "" {
				scopes = append(scopes, trimmed)
			}
		}
		out = append(out, PluginAuthorizationView{
			ID:            row.ID,
			PluginID:      row.PluginID,
			PluginName:    row.PluginName,
			PluginVersion: row.PluginVersion,
			Scopes:        ScopeInfos(scopes),
			CreatedAt:     row.CreatedAt,
			LastUsedAt:    row.LastUsedAt,
		})
	}
	return out, nil
}

// RevokeAuthorization 用户撤销指定插件授权
func (s *PluginAuthService) RevokeAuthorization(ctx context.Context, userID string, id int64) error {
	if id <= 0 {
		return ErrInvalidInput
	}
	ok, err := s.repo.Revoke(ctx, id, userID, s.now())
	if err != nil {
		return err
	}
	if !ok {
		return ErrPluginAuthNotFound
	}
	return nil
}

// RevokeSelf 插件令牌主动注销自身授权（退出登录）
func (s *PluginAuthService) RevokeSelf(ctx context.Context, authorizationID int64) error {
	if authorizationID <= 0 {
		return ErrInvalidInput
	}
	if _, err := s.repo.RevokeByID(ctx, authorizationID, s.now()); err != nil {
		return err
	}
	return nil
}

// ValidatePluginToken 校验插件令牌并返回身份信息
func (s *PluginAuthService) ValidatePluginToken(ctx context.Context, token string) (*PluginTokenIdentity, error) {
	token = strings.TrimSpace(token)
	if !strings.HasPrefix(token, pluginAuthTokenPrefix) || len(token) > 256 {
		return nil, ErrPluginTokenInvalid
	}
	auth, err := s.repo.GetActiveByTokenHash(ctx, hashPluginAuthSecret(token))
	if err != nil {
		logrus.WithError(err).Warn("plugin auth: query token failed")
		return nil, ErrPluginTokenInvalid
	}
	if auth == nil {
		return nil, ErrPluginTokenInvalid
	}
	now := s.now()
	if auth.LastUsedAt == nil || now.Sub(*auth.LastUsedAt) >= pluginAuthTouchInterval {
		if err := s.repo.TouchLastUsed(ctx, auth.ID, now); err != nil {
			logrus.WithError(err).Warn("plugin auth: touch last used failed")
		}
	}
	scopes := make([]string, 0, 3)
	for _, id := range strings.Split(auth.Scopes, ",") {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			scopes = append(scopes, trimmed)
		}
	}
	return &PluginTokenIdentity{
		AuthorizationID: auth.ID,
		PluginID:        auth.PluginID,
		PluginName:      auth.PluginName,
		PluginVersion:   auth.PluginVersion,
		Scopes:          scopes,
		UserID:          auth.UserID,
		UserName:        auth.UserName,
		DisplayName:     auth.DisplayName,
		Avatar:          auth.Avatar,
		CreatedAt:       auth.CreatedAt,
		LastUsedAt:      auth.LastUsedAt,
	}, nil
}
