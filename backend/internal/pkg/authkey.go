package pkg

// SessionVersionKey 用户会话版本号的 Redis 键。
// 鉴权中间件与 AuthService 必须共用这一个构造函数，避免两边各写一份字面量后静默失配。
func SessionVersionKey(userID string) string {
	return "auth:sessionVersion:" + userID
}
