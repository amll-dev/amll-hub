package service

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	logrus "github.com/sirupsen/logrus"
)

const (
	defaultQMCookieKey  = "qm:cookie"
	defaultNCMCookieKey = "ncm:cookie"
	// credentialLoggedOutSentinel 显式登出标记：写入 Redis 后，重启也不再回退环境变量初值
	credentialLoggedOutSentinel = "__amll_hub_logged_out__"
	// credentialEncryptedPrefix Redis 中加密凭据的前缀；无前缀视为旧明文，读取时兼容
	credentialEncryptedPrefix = "enc:v1:"
)

type qmRedisStore struct {
	redis  *redis.Client
	key    string
	encKey []byte

	mu  sync.RWMutex
	mem string
}

// newQMCookieStore 构造 QQ 音乐凭据存储，initial 为环境变量里的初始 cookie
func newQMCookieStore(redisClient *redis.Client, key, initial, encryptionSecret string) *qmRedisStore {
	return newRedisCredentialStore(redisClient, key, defaultQMCookieKey, initial, encryptionSecret)
}

// newNCMCredentialStore 构造网易云凭据存储，initial 为环境变量里的初始 cookie
func newNCMCredentialStore(redisClient *redis.Client, key, initial, encryptionSecret string) *qmRedisStore {
	return newRedisCredentialStore(redisClient, key, defaultNCMCookieKey, initial, encryptionSecret)
}

func newRedisCredentialStore(redisClient *redis.Client, key, defaultKey, initial, encryptionSecret string) *qmRedisStore {
	if strings.TrimSpace(key) == "" {
		key = defaultKey
	}
	var encKey []byte
	if strings.TrimSpace(encryptionSecret) != "" {
		sum := sha256.Sum256([]byte(encryptionSecret))
		encKey = sum[:]
	}
	return &qmRedisStore{redis: redisClient, key: key, encKey: encKey, mem: strings.TrimSpace(initial)}
}

// encodeStored 使用 AES-256-GCM 加密 Cookie；未配置密钥时降级为明文（兼容旧部署）
func (s *qmRedisStore) encodeStored(plain string) (string, error) {
	if len(s.encKey) == 0 {
		return plain, nil
	}
	block, err := aes.NewCipher(s.encKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, nonce, []byte(plain), nil)
	return credentialEncryptedPrefix + base64.StdEncoding.EncodeToString(append(nonce, sealed...)), nil
}

// decodeStored 解析 Redis 中的凭据：带前缀的密文需解密，旧明文直接返回
func (s *qmRedisStore) decodeStored(raw string) (string, error) {
	if !strings.HasPrefix(raw, credentialEncryptedPrefix) {
		return raw, nil
	}
	if len(s.encKey) == 0 {
		return "", errors.New("credential encryption key is not configured")
	}
	payload, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(raw, credentialEncryptedPrefix))
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(s.encKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(payload) < gcm.NonceSize() {
		return "", errors.New("encrypted credential payload too short")
	}
	nonce, ciphertext := payload[:gcm.NonceSize()], payload[gcm.NonceSize():]
	plain, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

// Load 优先读 Redis，未命中或不可用时回落内存值。
// Redis 中为显式登出标记时直接返回空，不回退环境变量初值。
func (s *qmRedisStore) Load() (string, error) {
	if s.redis != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()

		v, err := s.redis.Get(ctx, s.key).Result()
		switch {
		case err == nil && strings.TrimSpace(v) == credentialLoggedOutSentinel:
			s.setMem("")
			return "", nil
		case err == nil && strings.TrimSpace(v) != "":
			decoded, decErr := s.decodeStored(v)
			if decErr != nil {
				logrus.WithError(decErr).Warn("qm: 解密 Redis 凭据失败，改用本地初值")
				break
			}
			initial := s.memValue()
			if cookieIssuedAt(initial) > cookieIssuedAt(decoded) {
				logrus.Info("qm: 环境变量 cookie 比 Redis 中的更新，改用环境变量并回写 Redis")
				// Save 失败只告警，本次启动仍使用新 cookie
				if err := s.Save(initial); err != nil {
					logrus.WithError(err).Warn("qm: 回写环境变量 cookie 失败")
				}
				return initial, nil
			}
			s.setMem(decoded)
			return decoded, nil
		case err == nil:
			// Redis 存在但为空串时同样按已登出处理，避免环境变量凭据被复活
			s.setMem("")
			return "", nil
		case err != nil && err != redis.Nil:
			logrus.WithError(err).Warn("qm: 读取 Redis 凭据失败，改用本地初值")
		}
	}
	return s.memValue(), nil
}

// cookieIssuedAt 取 cookie 里 musickey 的签发时间，用于判断两份凭据谁更新。
// 缺失或非数字时返回 0，此时仍以 Redis 为准。
func cookieIssuedAt(cookie string) int64 {
	for _, item := range strings.Split(cookie, ";") {
		k, v, ok := strings.Cut(strings.TrimSpace(item), "=")
		if !ok || strings.TrimSpace(k) != "psrf_musickey_createtime" {
			continue
		}
		n, _ := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
		return n
	}
	return 0
}

// Save 整体替换 cookie，不能只写 musickey；写 Redis 失败时返回错误
func (s *qmRedisStore) Save(cookie string) error {
	cookie = strings.TrimSpace(cookie)
	s.setMem(cookie)
	if s.redis == nil {
		return nil
	}

	stored, err := s.encodeStored(cookie)
	if err != nil {
		logrus.WithError(err).Warn("qm: 加密凭据失败，本次续期仅在进程内生效")
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	// 不设过期：凭据需长期保留
	if err := s.redis.Set(ctx, s.key, stored, 0).Err(); err != nil {
		// 落盘失败不阻断本次续期，否则调用方会连同内存态一起丢弃
		logrus.WithError(err).Warn("qm: 写入 Redis 凭据失败，本次续期仅在进程内生效")
		return err
	}
	return nil
}

// Clear 彻底登出：向 Redis 写入登出标记并清空内存凭据；写 Redis 失败时返回错误，避免假登出
func (s *qmRedisStore) Clear() error {
	if s.redis == nil {
		s.setMem("")
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := s.redis.Set(ctx, s.key, credentialLoggedOutSentinel, 0).Err(); err != nil {
		logrus.WithError(err).Warn("qm: 写入 Redis 登出标记失败，本次登出未生效")
		return err
	}
	s.setMem("")
	return nil
}

func (s *qmRedisStore) setMem(v string) {
	s.mu.Lock()
	s.mem = v
	s.mu.Unlock()
}

func (s *qmRedisStore) memValue() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.mem
}
