package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/sirupsen/logrus"

	"github.com/amll-dev/amll-hub/backend/internal/infrastructure"
	"github.com/amll-dev/amll-hub/backend/internal/infrastructure/device"
	"github.com/amll-dev/amll-hub/backend/internal/pkg"
)

const (
	// loginRiskTTL 设备/地点记录的保留时长
	loginRiskTTL = 180 * 24 * time.Hour
)

// SecurityNotice 新设备/异地登录的站内通知素材
type SecurityNotice struct {
	// Type new_device / new_location
	Type     string `json:"type"`
	Device   string `json:"device,omitempty"`
	Location string `json:"location,omitempty"`
	IP       string `json:"ip,omitempty"`
	Time     string `json:"time"`
}

// LoginRiskService 新设备/异地登录的站内通知判定。
//
// 与 Casdoor 的 CheckSigninRisk 相互独立：Casdoor 负责邮件（仅 /api/login 链路），
// 这里负责所有登录方式的站内通知，两边使用同一个 deviceId 与客户端 IP。
type LoginRiskService struct {
	rdb     *redis.Client
	locator ipLocationFinder
	// locationEnabled 是否启用「异地」维度。
	// 未配置 TRUSTED_PROXIES 时 ClientIP 恒为代理内网地址，无法解析地点
	locationEnabled bool
}

// NewLoginRiskService 创建风险服务；ipDBFile 为空或加载失败时退化为网段判定
func NewLoginRiskService(rdb *redis.Client, ipDBFile string) *LoginRiskService {
	s := &LoginRiskService{rdb: rdb, locationEnabled: true}
	if ipDBFile != "" {
		loc, err := newIPLocator(ipDBFile)
		if err != nil {
			logrus.WithError(err).Warnf("load ip database %s failed, fallback to network prefix", ipDBFile)
		} else {
			s.locator = loc
		}
	}
	return s
}

// SetLocationEnabled 显式开关「异地」维度（未配置 TRUSTED_PROXIES 时由启动流程关闭）
func (s *LoginRiskService) SetLocationEnabled(enabled bool) {
	if s == nil {
		return
	}
	s.locationEnabled = enabled
}

// LocationEnabled 当前是否启用异地维度，供健康检查 / 管理端展示
func (s *LoginRiskService) LocationEnabled() bool {
	return s != nil && s.locationEnabled
}

func loginLocationKey(userID string) string { return "auth:locations:" + userID }

// Evaluate 判断本次登录是否属于新设备/新地点，并把本次登录记录到 Redis。
// 首次登录只记录不通知；同一设备/地点只通知一次。
func (s *LoginRiskService) Evaluate(ctx context.Context, userID string, meta infrastructure.LoginMeta) []SecurityNotice {
	if s == nil || s.rdb == nil || userID == "" {
		return nil
	}

	ip := normalizeClientIP(meta.ClientIP)
	if ip == "" {
		return nil
	}
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return nil
	}

	// 私网 / 回环 IP（反向代理地址、内网直连）解析不出地区，
	// 只保留设备维度判定，避免整条提醒链路因为拿不到公网 IP 而完全静默
	location := ""
	if s.locationEnabled && !parsed.IsLoopback() && !parsed.IsPrivate() && !parsed.IsLinkLocalUnicast() {
		location = s.resolveLocation(ip)
	}

	deviceID := strings.TrimSpace(meta.DeviceID)
	if deviceID == "" && location == "" {
		return nil
	}

	deviceKey := pkg.LoginDevicesKey(userID)
	locationKey := loginLocationKey(userID)

	deviceCount, err := s.rdb.HLen(ctx, deviceKey).Result()
	if err != nil {
		logrus.WithError(err).Warn("read login devices failed")
		return nil
	}
	locationCount, err := s.rdb.SCard(ctx, locationKey).Result()
	if err != nil {
		logrus.WithError(err).Warn("read login locations failed")
		return nil
	}
	firstLogin := deviceCount == 0 && locationCount == 0

	newDevice := false
	if deviceID != "" {
		known, err := s.rdb.HExists(ctx, deviceKey, deviceID).Result()
		if err != nil {
			logrus.WithError(err).Warn("check login device failed")
		} else {
			newDevice = !known
		}
	}

	newLocation := false
	if location != "" {
		known, err := s.rdb.SIsMember(ctx, locationKey, location).Result()
		if err != nil {
			logrus.WithError(err).Warn("check login location failed")
		} else {
			newLocation = !known
		}
	}

	now := time.Now()
	deviceName := device.Describe(meta.UserAgent, meta.Hints)

	var notices []SecurityNotice
	if !firstLogin {
		if newDevice {
			notices = append(notices, SecurityNotice{
				Type:     "new_device",
				Device:   deviceName,
				Location: location,
				IP:       ip,
				Time:     now.Format(time.RFC3339),
			})
		}
		if newLocation {
			notices = append(notices, SecurityNotice{
				Type:     "new_location",
				Device:   deviceName,
				Location: location,
				IP:       ip,
				Time:     now.Format(time.RFC3339),
			})
		}
	}

	if deviceID != "" {
		// 设备记录存 JSON 详情，账号安全页直接读这份数据
		if payload, err := json.Marshal(loginDeviceRecord{
			Name:     deviceName,
			IP:       ip,
			Location: location,
			LastSeen: now.Unix(),
		}); err == nil {
			if err := s.rdb.HSet(ctx, deviceKey, deviceID, payload).Err(); err == nil {
				_ = s.rdb.Expire(ctx, deviceKey, loginRiskTTL).Err()
			}
		}
		// 同一设备重新登录时解除此前的单独下线标记，否则新签发的 token 会被立刻拒掉
		_ = s.rdb.HDel(ctx, pkg.RevokedDevicesKey(userID), deviceID).Err()
	}
	if location != "" {
		if err := s.rdb.SAdd(ctx, locationKey, location).Err(); err == nil {
			_ = s.rdb.Expire(ctx, locationKey, loginRiskTTL).Err()
		}
	}

	return notices
}

// resolveLocation 国家 省 市；没有 IP 库时退化为 /16 或 /48 网段
func (s *LoginRiskService) resolveLocation(ip string) string {
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return ""
	}

	if s.locator != nil && parsed.To4() != nil {
		country, region, city := s.locator.find(ip)
		if country != "" || region != "" || city != "" {
			return strings.TrimSpace(strings.Join([]string{country, region, city}, " "))
		}
	}

	if v4 := parsed.To4(); v4 != nil {
		return fmt.Sprintf("%d.%d.0.0/16", v4[0], v4[1])
	}
	return fmt.Sprintf("%s/48", parsed.Mask(net.CIDRMask(48, 128)).String())
}

// normalizeClientIP 去掉端口，兼容 X-Forwarded-For 里带多个地址的情况
func normalizeClientIP(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if idx := strings.IndexByte(raw, ','); idx >= 0 {
		raw = strings.TrimSpace(raw[:idx])
	}
	if host, _, err := net.SplitHostPort(raw); err == nil {
		raw = host
	}
	return strings.Trim(raw, "[]")
}

// loginDeviceRecord 存进 Redis 的单台设备详情（auth:devices:{uid} 的 hash value）
type loginDeviceRecord struct {
	Name     string `json:"name"`
	IP       string `json:"ip"`
	Location string `json:"location"`
	LastSeen int64  `json:"lastSeen"`
}

// LoginDevice 账号安全页展示的一台登录设备
type LoginDevice struct {
	DeviceID string `json:"deviceId"`
	Name     string `json:"name"`
	IP       string `json:"ip"`
	Location string `json:"location"`
	LastSeen string `json:"lastSeen"` // RFC3339；旧记录缺失时为空串
	Current  bool   `json:"current"`
}

// ListLoginDevices 列出用户的登录设备，按最后登录时间倒序。
// 扩展前的旧值只是 unix 时间戳，解析时降级为「只有最后登录时间」。
func (s *LoginRiskService) ListLoginDevices(ctx context.Context, userID, currentDeviceID string) ([]LoginDevice, error) {
	devices := make([]LoginDevice, 0)
	if s == nil || s.rdb == nil || userID == "" {
		return devices, nil
	}

	raw, err := s.rdb.HGetAll(ctx, pkg.LoginDevicesKey(userID)).Result()
	if err != nil {
		return nil, err
	}

	type entry struct {
		id  string
		rec loginDeviceRecord
	}
	entries := make([]entry, 0, len(raw))
	for id, value := range raw {
		entries = append(entries, entry{id: id, rec: parseLoginDeviceRecord(value)})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].rec.LastSeen != entries[j].rec.LastSeen {
			return entries[i].rec.LastSeen > entries[j].rec.LastSeen
		}
		return entries[i].id < entries[j].id
	})

	for _, e := range entries {
		lastSeen := ""
		if e.rec.LastSeen > 0 {
			lastSeen = time.Unix(e.rec.LastSeen, 0).Format(time.RFC3339)
		}
		devices = append(devices, LoginDevice{
			DeviceID: e.id,
			Name:     e.rec.Name,
			IP:       e.rec.IP,
			Location: e.rec.Location,
			LastSeen: lastSeen,
			Current:  currentDeviceID != "" && e.id == currentDeviceID,
		})
	}
	return devices, nil
}

// RevokeLoginDevice 单独下线一台设备：立即失效该设备已签发的 token，并从设备列表移除。
// 该设备再次登录时 Evaluate 会清掉这里的标记。
func (s *LoginRiskService) RevokeLoginDevice(ctx context.Context, userID, deviceID string) error {
	if s == nil || s.rdb == nil {
		return errors.New("设备服务不可用")
	}
	userID = strings.TrimSpace(userID)
	deviceID = strings.TrimSpace(deviceID)
	if userID == "" || deviceID == "" {
		return ErrInvalidInput
	}

	pipe := s.rdb.TxPipeline()
	pipe.HSet(ctx, pkg.RevokedDevicesKey(userID), deviceID, time.Now().Unix())
	pipe.Expire(ctx, pkg.RevokedDevicesKey(userID), loginRiskTTL)
	pipe.HDel(ctx, pkg.LoginDevicesKey(userID), deviceID)
	_, err := pipe.Exec(ctx)
	return err
}

// parseLoginDeviceRecord 兼容扩展前的旧值（纯 unix 时间戳字符串）
func parseLoginDeviceRecord(value string) loginDeviceRecord {
	value = strings.TrimSpace(value)
	if value == "" {
		return loginDeviceRecord{}
	}
	if strings.HasPrefix(value, "{") {
		var rec loginDeviceRecord
		if err := json.Unmarshal([]byte(value), &rec); err == nil {
			return rec
		}
	}
	if ts, err := strconv.ParseInt(value, 10, 64); err == nil {
		return loginDeviceRecord{LastSeen: ts}
	}
	return loginDeviceRecord{}
}
