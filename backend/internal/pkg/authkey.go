package pkg

// SessionVersionKey 用户会话版本号的 Redis 键。
// 鉴权中间件与 AuthService 必须共用这一个构造函数，避免两边各写一份字面量后静默失配。
func SessionVersionKey(userID string) string {
	return "auth:sessionVersion:" + userID
}

// LoginDevicesKey 用户登录过的设备记录（Hash：deviceID → JSON）。
// 键名沿用历史值 auth:devices:*；鉴权中间件不读，只有 LoginRiskService 读写。
func LoginDevicesKey(userID string) string {
	return "auth:devices:" + userID
}

// RevokedDevicesKey 用户单独下线过的设备（Hash：deviceID → 下线时间戳）。
// 鉴权中间件在 sessionVersion 之外额外校验这里；同设备重新登录时会被清除。
func RevokedDevicesKey(userID string) string {
	return "auth:revokedDevices:" + userID
}
