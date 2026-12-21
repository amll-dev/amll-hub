package middleware

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/amll-dev/amll-hub/backend/internal/pkg"
	"github.com/gin-gonic/gin"
)

const (
	// PluginAuthorizationIDKey context 中存储插件授权记录 ID 的 key
	PluginAuthorizationIDKey = "plugin_authorization_id"
	// PluginIDKey context 中存储插件 ID 的 key
	PluginIDKey = "plugin_id"
	// PluginNameKey context 中存储插件名称的 key
	PluginNameKey = "plugin_name"
	// PluginVersionKey context 中存储插件版本的 key
	PluginVersionKey = "plugin_version"
	// PluginScopesKey context 中存储插件权限列表的 key
	PluginScopesKey = "plugin_scopes"
	// PluginAuthorizedAtKey context 中存储授权时间的 key
	PluginAuthorizedAtKey = "plugin_authorized_at"
)

// PluginTokenInfo 插件令牌校验结果
type PluginTokenInfo struct {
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
}

// PluginTokenValidator 插件令牌校验器（由 handler/service 实现）
type PluginTokenValidator interface {
	ValidatePluginToken(ctx context.Context, token string) (*PluginTokenInfo, error)
}

// PluginAuth 校验插件令牌（Opaque Token，前缀 ahp_），并按需校验权限。
// 只用于 /api/v1/plugin-auth/* 下的插件专用接口，不替代普通用户 JWT 鉴权。
func PluginAuth(validator PluginTokenValidator, requiredScope string) gin.HandlerFunc {
	return func(c *gin.Context) {
		token := bearerToken(c.GetHeader("Authorization"))
		if token == "" || validator == nil {
			pkg.Fail(c, http.StatusUnauthorized, http.StatusUnauthorized, "缺少插件授权令牌，请重新登录")
			c.Abort()
			return
		}
		info, err := validator.ValidatePluginToken(c.Request.Context(), token)
		if err != nil || info == nil {
			pkg.Fail(c, http.StatusUnauthorized, http.StatusUnauthorized, "插件授权已失效，请重新登录")
			c.Abort()
			return
		}
		if requiredScope != "" && !pluginScopesContain(info.Scopes, requiredScope) {
			pkg.Fail(c, http.StatusForbidden, http.StatusForbidden, "插件未获得执行该操作所需的授权")
			c.Abort()
			return
		}
		c.Set(PluginAuthorizationIDKey, info.AuthorizationID)
		c.Set(PluginIDKey, info.PluginID)
		c.Set(PluginNameKey, info.PluginName)
		c.Set(PluginVersionKey, info.PluginVersion)
		c.Set(PluginScopesKey, info.Scopes)
		c.Set(PluginAuthorizedAtKey, info.CreatedAt)
		// 复用普通用户身份上下文，投稿/上传等现有 handler 可按 currentUser 正常读取
		c.Set(UserIDKey, info.UserID)
		c.Set(UserNameKey, info.UserName)
		c.Set(UserDisplayNameKey, info.DisplayName)
		c.Set(UserAvatarKey, info.Avatar)
		c.Next()
	}
}

func pluginScopesContain(scopes []string, want string) bool {
	for _, scope := range scopes {
		if strings.TrimSpace(scope) == want {
			return true
		}
	}
	return false
}

// GetPluginAuthorizationID 从 context 获取插件授权记录 ID
func GetPluginAuthorizationID(c *gin.Context) int64 {
	if v, ok := c.Get(PluginAuthorizationIDKey); ok {
		if id, ok := v.(int64); ok {
			return id
		}
	}
	return 0
}

// GetPluginID 从 context 获取插件 ID
func GetPluginID(c *gin.Context) string {
	if v, ok := c.Get(PluginIDKey); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

// GetPluginName 从 context 获取插件名称
func GetPluginName(c *gin.Context) string {
	if v, ok := c.Get(PluginNameKey); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

// GetPluginVersion 从 context 获取插件版本
func GetPluginVersion(c *gin.Context) string {
	if v, ok := c.Get(PluginVersionKey); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

// GetPluginScopes 从 context 获取插件权限列表
func GetPluginScopes(c *gin.Context) []string {
	if v, ok := c.Get(PluginScopesKey); ok {
		if scopes, ok := v.([]string); ok {
			return scopes
		}
	}
	return nil
}

// GetPluginAuthorizedAt 从 context 获取授权时间
func GetPluginAuthorizedAt(c *gin.Context) time.Time {
	if v, ok := c.Get(PluginAuthorizedAtKey); ok {
		if at, ok := v.(time.Time); ok {
			return at
		}
	}
	return time.Time{}
}
